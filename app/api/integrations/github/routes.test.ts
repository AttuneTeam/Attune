import { NextRequest } from "next/server";
import { GitHubApiError } from "@/lib/github/client";
import { cookieKey, requireGitHubConfig } from "@/lib/github/config";
import { seal, STATE_COOKIE, TOKEN_COOKIE } from "@/lib/github/session";
import { GET as callback } from "./callback/route";
import { GET as connect } from "./connect/route";
import { GET as list, PUT as save } from "./repos/route";
import { DELETE as disconnect } from "./route";

const mocks = vi.hoisted(() => ({
  actor: { current: null as Record<string, unknown> | null },
  filters: { current: [] as { config: { repo?: string } | null }[] },
  exchangeCode: vi.fn(),
  listAccessible: vi.fn(),
  loadTrackedRepos: vi.fn(),
  saveTrackedRepos: vi.fn(),
}));
vi.mock("@/lib/github/actor", () => ({ getGitHubActor: async () => mocks.actor.current }));
vi.mock("@/lib/github/service", () => ({ getServiceClient: () => "service" }));
vi.mock("@/lib/github/client", async (original) => ({
  ...(await original<typeof import("@/lib/github/client")>()),
  exchangeCode: mocks.exchangeCode,
  listAccessible: mocks.listAccessible,
}));
vi.mock("@/lib/github/repos", async (original) => ({
  ...(await original<typeof import("@/lib/github/repos")>()),
  loadTrackedRepos: mocks.loadTrackedRepos,
  saveTrackedRepos: mocks.saveTrackedRepos,
}));

const BASE = "https://attune.test/api/integrations/github";
const repo = (repoId: number, fullName = `acme/r${repoId}`) => ({
  repoId,
  fullName,
  private: true,
  installationId: 1,
  accountLogin: fullName.split("/")[0],
});
const sealed = (value: string, userId = "user-1") =>
  seal(value, userId, cookieKey(requireGitHubConfig()), 60);

function request(path: string, cookies: Record<string, string> = {}, body?: unknown) {
  return new NextRequest(`${BASE}${path}`, {
    headers: {
      cookie: Object.entries(cookies)
        .map(([name, value]) => `${name}=${value}`)
        .join("; "),
    },
    ...(body !== undefined && { method: "PUT", body: JSON.stringify(body) }),
  });
}
const signedIn = () => ({ [TOKEN_COOKIE]: sealed("ghu_token") });
const location = (response: Response) => response.headers.get("location") ?? "";

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const name of ["SLUG", "CLIENT_ID", "CLIENT_SECRET", "PRIVATE_KEY"]) {
    vi.stubEnv(`GITHUB_APP_${name}`, `test-${name}`);
  }
  const query = {
    select: () => query,
    eq: () => query,
    then: (resolve: (value: unknown) => void) => resolve({ data: mocks.filters.current }),
  };
  mocks.filters.current = [];
  mocks.actor.current = {
    supabase: { from: () => query },
    userId: "user-1",
    organizationId: "org-1",
    isOwner: true,
  };
  mocks.exchangeCode.mockResolvedValue({ token: "ghu_new", expiresIn: 28_800 });
  mocks.listAccessible.mockResolvedValue({
    installations: [{ installationId: 1, accountLogin: "acme" }],
    repos: [repo(1), repo(2)],
  });
  mocks.loadTrackedRepos.mockResolvedValue([]);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("connecting", () => {
  it("sends a fresh state to GitHub and keeps a sealed copy", async () => {
    const [first, second] = [await connect(request("/connect")), await connect(request("/connect"))];
    const url = new URL(location(first));
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    const state = url.searchParams.get("state")!;
    expect(state).not.toBe(new URL(location(second)).searchParams.get("state"));
    const cookie = first.headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).not.toContain(state);
  });

  it("can go to the install page instead", async () => {
    const url = new URL(location(await connect(request("/connect?install=1"))));
    expect(url.pathname).toBe("/apps/test-SLUG/installations/new");
    expect(url.searchParams.get("state")).toBeTruthy();
  });

  it("finishes sign-in, uses up the state and hides the token", async () => {
    const response = await callback(
      request("/callback?code=c&state=s&installation_id=999", { [STATE_COOKIE]: sealed("s") }),
    );
    expect(location(response)).toBe("https://attune.test/account?github=choose");
    const cookies = response.headers.getSetCookie();
    expect(cookies.find((c) => c.startsWith(`${STATE_COOKIE}=`))).toContain("Max-Age=0");
    expect(cookies.find((c) => c.startsWith(`${TOKEN_COOKIE}=`))).toContain("HttpOnly");
    expect(cookies.join()).not.toContain("ghu_new");
  });

  it.each([
    ["no cookie", () => ({})],
    ["another state", () => ({ [STATE_COOKIE]: sealed("other") })],
    ["another user's state", () => ({ [STATE_COOKIE]: sealed("s", "user-2") })],
  ])("refuses a callback with %s", async (_, cookies) => {
    const response = await callback(request("/callback?code=c&state=s", cookies()));
    expect(location(response)).toContain("github=error");
    expect(mocks.exchangeCode).not.toHaveBeenCalled();
  });

  it("explains when an admin still has to approve", async () => {
    const response = await callback(
      request("/callback?setup_action=request&state=s", { [STATE_COOKIE]: sealed("s") }),
    );
    expect(location(response)).toContain("github=pending");
  });
});

describe("choosing repos", () => {
  it("suggests the repos the old filters named, only the first time", async () => {
    mocks.listAccessible.mockResolvedValue({
      installations: [{ installationId: 1, accountLogin: "acme" }],
      repos: [repo(1), repo(2, "beta/web"), repo(3, "beta/api")],
    });
    mocks.filters.current = [{ config: { repo: "Acme" } }, { config: { repo: "beta/api" } }, { config: null }];
    const first = await (await list(request("/repos", signedIn()))).json();
    expect(first).toMatchObject({ selected: [1, 3], isSuggestion: true });

    mocks.loadTrackedRepos.mockResolvedValue([repo(2, "beta/web")]);
    const later = await (await list(request("/repos", signedIn()))).json();
    expect(later).toMatchObject({ selected: [2], isSuggestion: false });
  });

  it("saves what GitHub says about the chosen repos, not what the browser says", async () => {
    const response = await save(request("/repos", signedIn(), { repoIds: [2, 2] }));
    expect(response.status).toBe(200);
    expect(mocks.saveTrackedRepos).toHaveBeenCalledWith("service", "org-1", [repo(2)]);
  });

  it("refuses a repo this person cannot see", async () => {
    const response = await save(request("/repos", signedIn(), { repoIds: [1, 666] }));
    expect(response.status).toBe(403);
    expect(mocks.saveTrackedRepos).not.toHaveBeenCalled();
  });

  it("keeps a repo that another owner chose", async () => {
    mocks.loadTrackedRepos.mockResolvedValue([repo(9)]);
    const listed = await (await list(request("/repos", signedIn()))).json();
    expect(listed.repos.map((r: { repoId: number }) => r.repoId)).toEqual([1, 2, 9]);
    expect((await save(request("/repos", signedIn(), { repoIds: [1, 9] }))).status).toBe(200);
  });

  it("limits how many can be followed", async () => {
    const repoIds = Array.from({ length: 31 }, (_, i) => i + 1);
    expect((await save(request("/repos", signedIn(), { repoIds }))).status).toBe(400);
  });

  it("asks for a new sign-in when the token is missing or refused", async () => {
    expect((await list(request("/repos"))).status).toBe(428);
    mocks.listAccessible.mockRejectedValue(new GitHubApiError(401));
    expect((await list(request("/repos", signedIn()))).status).toBe(428);
    mocks.listAccessible.mockRejectedValue(new GitHubApiError(500));
    expect((await list(request("/repos", signedIn()))).status).toBe(502);
  });
});

describe("permissions", () => {
  it("lets only owners change anything", async () => {
    mocks.actor.current!.isOwner = false;
    expect(location(await connect(request("/connect")))).toContain("github=error");
    expect((await list(request("/repos", signedIn()))).status).toBe(403);
    expect((await save(request("/repos", signedIn(), { repoIds: [1] }))).status).toBe(403);
    expect((await disconnect()).status).toBe(403);
    expect(mocks.saveTrackedRepos).not.toHaveBeenCalled();
  });

  it("requires a signed-in user", async () => {
    mocks.actor.current = null;
    expect(location(await connect(request("/connect")))).toBe("https://attune.test/login");
    expect((await list(request("/repos"))).status).toBe(401);
    expect((await disconnect()).status).toBe(401);
  });

  it("disconnects by following nothing", async () => {
    expect((await disconnect()).status).toBe(200);
    expect(mocks.saveTrackedRepos).toHaveBeenCalledWith("service", "org-1", []);
  });
});
