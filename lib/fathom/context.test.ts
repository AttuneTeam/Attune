import { findUserId, requireEnv } from "./context";
import type { SupabaseClient } from "@supabase/supabase-js";

const clientWithUsers = (...pages: Array<Array<{ id: string; email?: string }>>) => {
  const listUsers = vi.fn(async ({ page }: { page: number }) => ({
    data: { users: pages[page - 1] ?? [] },
    error: null,
  }));
  return {
    client: { auth: { admin: { listUsers } } } as unknown as SupabaseClient,
    listUsers,
  };
};

describe("findUserId", () => {
  it("finds an account by email, whatever the case", async () => {
    const { client } = clientWithUsers([{ id: "u1", email: "owner@example.test" }]);
    expect(await findUserId(client, "Owner@Example.test")).toBe("u1");
  });

  it("looks beyond the first page of accounts", async () => {
    const full = Array.from({ length: 1000 }, (_, i) => ({ id: `x${i}`, email: `${i}@x.test` }));
    const { client } = clientWithUsers(full, [{ id: "u1", email: "owner@example.test" }]);
    expect(await findUserId(client, "owner@example.test")).toBe("u1");
  });

  it("fails clearly when no account has that email", async () => {
    const { client } = clientWithUsers([]);
    await expect(findUserId(client, "owner@example.test")).rejects.toThrow(
      "No Attune account uses that email",
    );
  });
});

describe("requireEnv", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("names the missing variable", () => {
    vi.stubEnv("FATHOM_ENCRYPTION_KEY", "");
    expect(() => requireEnv("FATHOM_ENCRYPTION_KEY")).toThrow("FATHOM_ENCRYPTION_KEY is not set");
  });
});
