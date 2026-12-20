import { NextRequest } from "next/server";
import { DELETE, POST } from "./route";

const mocks = vi.hoisted(() => ({
  user: { current: null as { id: string; email: string } | null },
  connectFathom: vi.fn(),
  disconnectFathom: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: mocks.user.current } }) },
  }),
}));
vi.mock("@/lib/fathom/context", () => ({
  getServerContext: () => ({}),
  requireEnv: () => "https://attune.test",
}));
vi.mock("@/lib/fathom/connections", () => ({
  connectFathom: mocks.connectFathom,
  disconnectFathom: mocks.disconnectFathom,
}));

const connect = (body: unknown) =>
  POST(
    new NextRequest("https://attune.test/api/integrations/fathom", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );

describe("/api/integrations/fathom", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.user.current = { id: "user-1", email: "me@example.test" };
    mocks.connectFathom.mockResolvedValue("connected");
  });
  afterEach(() => vi.restoreAllMocks());

  it("connects the signed-in user, whoever the request claims to be", async () => {
    const response = await connect({
      apiKey: " key-1 ",
      calendarEmail: "Me@Work.test",
      managerId: "someone-else",
    });
    expect(response.status).toBe(200);
    expect(mocks.connectFathom).toHaveBeenCalledWith(
      {},
      {
        managerId: "user-1",
        apiKey: "key-1",
        calendarEmail: "me@work.test",
        appUrl: "https://attune.test",
      },
    );
    expect(await response.text()).not.toContain("key-1");
  });

  it("requires a signed-in user", async () => {
    mocks.user.current = null;
    expect((await connect({ apiKey: "k", calendarEmail: "a@b.test" })).status).toBe(401);
    expect((await DELETE()).status).toBe(401);
    expect(mocks.connectFathom).not.toHaveBeenCalled();
    expect(mocks.disconnectFathom).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { apiKey: "", calendarEmail: "a@b.test" },
    { apiKey: "two words", calendarEmail: "a@b.test" },
    { apiKey: "k", calendarEmail: "nope" },
  ])("rejects %j", async (body) => {
    expect((await connect(body)).status).toBe(400);
  });

  it.each([
    ["invalid_key", 400],
    ["already_connected", 409],
  ])("reports %s as %i", async (result, status) => {
    mocks.connectFathom.mockResolvedValue(result);
    expect((await connect({ apiKey: "k", calendarEmail: "a@b.test" })).status).toBe(status);
  });

  it("never echoes or logs the key when something breaks", async () => {
    mocks.connectFathom.mockRejectedValue(new Error("SECRET-KEY"));
    const response = await connect({ apiKey: "SECRET-KEY", calendarEmail: "a@b.test" });
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("SECRET-KEY");
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("SECRET-KEY");
  });

  it("keeps the connection when Fathom cannot be reached to disconnect", async () => {
    mocks.disconnectFathom.mockRejectedValue(new Error("down"));
    expect((await DELETE()).status).toBe(502);
  });
});
