import { findOwnerId, requireEnv } from "./context";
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

describe("findOwnerId", () => {
  it("finds the owner's account by email, whatever the case", async () => {
    const { client } = clientWithUsers([{ id: "u1", email: "owner@example.test" }]);
    expect(await findOwnerId(client, "Owner@Example.test")).toBe("u1");
  });

  it("looks beyond the first page of accounts", async () => {
    const full = Array.from({ length: 1000 }, (_, i) => ({ id: `x${i}`, email: `${i}@x.test` }));
    const { client } = clientWithUsers(full, [{ id: "u1", email: "owner@example.test" }]);
    expect(await findOwnerId(client, "owner@example.test")).toBe("u1");
  });

  it("fails clearly when no account has that email", async () => {
    const { client } = clientWithUsers([]);
    await expect(findOwnerId(client, "owner@example.test")).rejects.toThrow(
      "No Attune account matches ATTUNE_OWNER_EMAIL",
    );
  });
});

describe("requireEnv", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("names the missing variable", () => {
    vi.stubEnv("FATHOM_API_KEY", "");
    expect(() => requireEnv("FATHOM_API_KEY")).toThrow("FATHOM_API_KEY is not set");
  });
});
