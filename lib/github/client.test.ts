import { createVerify, generateKeyPairSync } from "node:crypto";
import {
  createAppJwt,
  exchangeCode,
  forgetInstallationTokens,
  getInstallationToken,
  graphql,
  listAccessible,
} from "./client";

/** RULE: no test may reach a real third-party API. `fetch` is always a stub. */
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const config = { slug: "attune", clientId: "Iv1.abc", clientSecret: "shh", privateKey };

describe("GitHub client", () => {
  const github = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

  beforeEach(() => {
    vi.stubGlobal("fetch", github);
    vi.stubEnv("GITHUB_APP_SLUG", config.slug);
    vi.stubEnv("GITHUB_APP_CLIENT_ID", config.clientId);
    vi.stubEnv("GITHUB_APP_CLIENT_SECRET", config.clientSecret);
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", privateKey.replace(/\n/g, "\\n"));
    github.mockReset();
    forgetInstallationTokens();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("signs a JWT GitHub can verify, valid for under ten minutes", () => {
    const [header, payload, signature] = createAppJwt(config, 1_000_000_000).split(".");
    const verified = createVerify("RSA-SHA256")
      .update(`${header}.${payload}`)
      .verify(publicKey, signature, "base64url");
    expect(verified).toBe(true);
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    expect(claims).toEqual({ iss: "Iv1.abc", iat: 999_940, exp: 1_000_540 });
  });

  it("reuses an installation token, reading a one-line key from the environment", async () => {
    github.mockResolvedValue(Response.json({ token: "ghs_1" }, { status: 201 }));
    expect(await getInstallationToken(7)).toBe("ghs_1");
    expect(await getInstallationToken(7)).toBe("ghs_1");
    expect(github).toHaveBeenCalledTimes(1);
    expect(github.mock.calls[0][0]).toBe(
      "https://api.github.com/app/installations/7/access_tokens",
    );
  });

  it("tries again after a token request fails", async () => {
    github.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await expect(getInstallationToken(7)).rejects.toMatchObject({ statusCode: 500 });
    github.mockResolvedValueOnce(Response.json({ token: "ghs_2" }));
    expect(await getInstallationToken(7)).toBe("ghs_2");
  });

  it("treats a refused code as a failure, though GitHub answers 200", async () => {
    github.mockResolvedValue(Response.json({ error: "bad_verification_code" }));
    await expect(exchangeCode(config, "x")).rejects.toMatchObject({ statusCode: 401 });
  });

  it("lists every page of repos and leaves out suspended installations", async () => {
    github.mockImplementation(async (address) => {
      const url = new URL(address);
      if (url.pathname === "/user/installations") {
        return Response.json({
          installations: [
            { id: 1, account: { login: "acme" }, suspended_at: null },
            { id: 2, account: { login: "old" }, suspended_at: "2026-01-01T00:00:00Z" },
          ],
        });
      }
      expect(url.pathname).toBe("/user/installations/1/repositories");
      const first = url.searchParams.get("page") === "1";
      return Response.json({
        repositories: Array.from({ length: first ? 100 : 3 }, (_, i) => ({
          id: (first ? 0 : 100) + i + 1,
          full_name: `acme/r${i}`,
          private: true,
        })),
      });
    });
    const { installations, repos } = await listAccessible("ghu_1");
    expect(installations).toEqual([{ installationId: 1, accountLogin: "acme" }]);
    expect(repos).toHaveLength(103);
    expect(repos[102]).toMatchObject({ repoId: 103, installationId: 1, accountLogin: "acme" });
  });

  it("fails on GraphQL errors even when some data came back", async () => {
    github.mockResolvedValue(
      Response.json({ data: { repository: null }, errors: [{ type: "NOT_FOUND" }] }),
    );
    await expect(graphql("t", "query", {})).rejects.toMatchObject({ statusCode: 404 });
  });
});
