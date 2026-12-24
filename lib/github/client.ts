import { createSign } from "node:crypto";
import { requireGitHubConfig, type GitHubAppConfig } from "./config";

const API = "https://api.github.com";
const TIMEOUT_MS = 15_000;
const PAGE_SIZE = 100;
/** 1,000 repos per GitHub account. Enough to choose from, and it always ends. */
const MAX_PAGES = 10;

/** Carries no response body: it can hold private repo names. */
export class GitHubApiError extends Error {
  constructor(readonly statusCode: number) {
    super(`GitHub returned ${statusCode}`);
    this.name = "GitHubApiError";
  }
}

export type AccessibleRepo = {
  repoId: number;
  fullName: string;
  private: boolean;
  installationId: number;
  accountLogin: string;
};

export type AccessibleInstallation = { installationId: number; accountLogin: string };

async function request<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      Authorization: `Bearer ${token}`,
    },
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new GitHubApiError(response.status);
  return (await response.json()) as T;
}

/** Follows pages until GitHub returns a short one. */
async function listAll<T>(path: string, key: string, token: string): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const body = await request<Record<string, T[]>>(
      `${path}?per_page=${PAGE_SIZE}&page=${page}`,
      token,
    );
    const items = body[key] ?? [];
    all.push(...items);
    if (items.length < PAGE_SIZE) break;
  }
  return all;
}

// ── As the signed-in person ─────────────────────────────────────────────────

export async function exchangeCode(
  { clientId, clientSecret }: GitHubAppConfig,
  code: string,
): Promise<{ token: string; expiresIn: number | null }> {
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new GitHubApiError(response.status);
  // A rejected code still comes back as 200, with `error` instead of a token.
  const body = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!body.access_token) throw new GitHubApiError(401);
  return { token: body.access_token, expiresIn: body.expires_in ?? null };
}

/** Only what this person can see, which may be less than the app itself can. */
export async function listAccessible(userToken: string): Promise<{
  installations: AccessibleInstallation[];
  repos: AccessibleRepo[];
}> {
  type Installation = {
    id: number;
    account: { login?: string; slug?: string } | null;
    suspended_at: string | null;
  };
  type Repo = { id: number; full_name: string; private: boolean };

  const found = await listAll<Installation>("/user/installations", "installations", userToken);
  const installations = found
    .filter((i) => !i.suspended_at)
    .map((i) => ({
      installationId: i.id,
      accountLogin: i.account?.login ?? i.account?.slug ?? "GitHub",
    }));
  const repos = await Promise.all(
    installations.map(async (installation) => {
      const path = `/user/installations/${installation.installationId}/repositories`;
      const list = await listAll<Repo>(path, "repositories", userToken);
      return list.map((repo) => ({
        ...installation,
        repoId: repo.id,
        fullName: repo.full_name,
        private: repo.private,
      }));
    }),
  );
  return { installations, repos: repos.flat() };
}

// ── As the app ──────────────────────────────────────────────────────────────

export function createAppJwt(
  { clientId, privateKey }: Pick<GitHubAppConfig, "clientId" | "privateKey">,
  now = Date.now(),
): string {
  const seconds = Math.floor(now / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  // Backdated a minute, as GitHub advises, in case our clock runs fast.
  const body = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    iat: seconds - 60,
    exp: seconds + 9 * 60,
    iss: clientId,
  })}`;
  return `${body}.${createSign("RSA-SHA256").update(body).sign(privateKey, "base64url")}`;
}

const tokens = new Map<number, { token: Promise<string>; until: number }>();
/** GitHub's tokens last an hour; stop using one well before that. */
const TOKEN_REUSE_MS = 50 * 60 * 1000;

export function getInstallationToken(installationId: number): Promise<string> {
  const cached = tokens.get(installationId);
  if (cached && cached.until > Date.now()) return cached.token;

  const token = (async () => {
    const body = await request<{ token: string }>(
      `/app/installations/${installationId}/access_tokens`,
      createAppJwt(requireGitHubConfig()),
      { method: "POST" },
    );
    return body.token;
  })();
  tokens.set(installationId, { token, until: Date.now() + TOKEN_REUSE_MS });
  // A failure must not be remembered for the next 50 minutes.
  token.catch(() => tokens.delete(installationId));
  return token;
}

export function forgetInstallationTokens(): void {
  tokens.clear();
}

export async function graphql<T>(
  token: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const body = await request<{ data?: T | null; errors?: { type?: string }[] }>("/graphql", token, {
    method: "POST",
    body: JSON.stringify({ query, variables }),
  });
  // GraphQL reports failures with a 200. Partial data would undercount silently.
  if (body.errors?.length || !body.data) {
    throw new GitHubApiError(body.errors?.[0]?.type === "NOT_FOUND" ? 404 : 502);
  }
  return body.data;
}
