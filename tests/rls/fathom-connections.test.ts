import { randomBytes } from "node:crypto";
import {
  connectFathom,
  disconnectFathom,
  ingestContextFor,
  loadConnection,
  refreshAllConnections,
} from "@/lib/fathom/connections";
import { adminClient, createTenant, isStackAvailable, SKIP_MESSAGE, type Tenant } from "./harness";

const suite = isStackAvailable() ? describe : describe.skip;
if (!isStackAvailable()) console.warn(SKIP_MESSAGE);

suite("Fathom connections", () => {
  let a: Tenant;
  let b: Tenant;
  const server = { supabase: adminClient(), encryptionKey: randomBytes(32) };
  const realFetch = globalThis.fetch;
  /** Stands in for Fathom only; database requests go through untouched. */
  const fathom = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

  beforeAll(async () => {
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      return url.startsWith("https://api.fathom.ai/") ? fathom(url, init) : realFetch(input, init);
    });
    a = await createTenant("fconn-a");
    b = await createTenant("fconn-b");
  });
  afterAll(async () => {
    await a?.destroy();
    await b?.destroy();
    vi.unstubAllGlobals();
  });
  beforeEach(async () => {
    await server.supabase
      .from("fathom_connections")
      .delete()
      .in("manager_id", [a.userId, b.userId]);
    fathom.mockReset().mockImplementation(async (url, init) => {
      if (init?.method === "POST")
        return Response.json({ id: "wh-1", secret: "whsec_c2VjcmV0" }, { status: 201 });
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      return Response.json({ items: [], next_cursor: null });
    });
  });

  const connect = (tenant: Tenant, apiKey = "KEY-1") =>
    connectFathom(server, {
      managerId: tenant.userId,
      apiKey,
      calendarEmail: tenant.email,
      appUrl: "https://attune.test/",
    });
  const find = (tenant: Tenant) => loadConnection(server, { managerId: tenant.userId });

  it("registers a webhook at the user's own address and keeps the secrets encrypted", async () => {
    expect(await connect(a)).toBe("connected");
    const connection = await find(a);
    expect(connection).toMatchObject({ apiKey: "KEY-1", webhookSecret: "whsec_c2VjcmV0" });
    expect(JSON.parse(fathom.mock.calls[0][1]!.body as string).destination_url).toBe(
      `https://attune.test/api/webhooks/fathom/${connection!.id}`,
    );
    expect(ingestContextFor(server, connection!)).toMatchObject({
      managerId: a.userId,
      ownerEmail: a.email,
    });

    const { data } = await server.supabase
      .from("fathom_connections")
      .select("*")
      .eq("manager_id", a.userId)
      .single();
    expect(JSON.stringify(data)).not.toMatch(/KEY-1|whsec_/);
  });

  it("shows users only their own connection, and never the credentials", async () => {
    await connect(a);
    const visible = "manager_id, calendar_email, created_at";
    expect((await a.client.from("fathom_connections").select(visible)).data).toHaveLength(1);
    expect((await b.client.from("fathom_connections").select(visible)).data).toEqual([]);
    for (const column of ["api_key_encrypted", "webhook_secret_encrypted", "*"]) {
      const { error } = await a.client.from("fathom_connections").select(column);
      expect(error?.code, column).toBe("42501");
    }
    const { error } = await a.client
      .from("fathom_connections")
      .update({ calendar_email: "x@x.test" })
      .eq("manager_id", a.userId);
    expect(error?.code).toBe("42501");
  });

  it("saves nothing when Fathom rejects the key", async () => {
    fathom.mockResolvedValue(new Response("", { status: 401 }));
    expect(await connect(a)).toBe("invalid_key");
    expect(await find(a)).toBeNull();
  });

  it("refuses a second connection and leaves no stray webhook behind", async () => {
    await connect(a);
    fathom.mockClear();
    expect(await connect(a, "KEY-2")).toBe("already_connected");
    expect(fathom).not.toHaveBeenCalled();
    expect((await find(a))!.apiKey).toBe("KEY-1");

    // Two clicks at once: one wins, and the loser's webhook is removed.
    await disconnectFathom(server, a.userId);
    fathom.mockClear();
    const results = await Promise.all([connect(a), connect(a)]);
    expect(results.sort()).toEqual(["already_connected", "connected"]);
    const count = (method: string) =>
      fathom.mock.calls.filter(([, init]) => init?.method === method).length;
    expect(count("POST") - count("DELETE")).toBe(1);
  });

  it("disconnects at both ends", async () => {
    await connect(a);
    await disconnectFathom(server, a.userId);
    const [url, init] = fathom.mock.calls.at(-1)!;
    expect(url).toBe("https://api.fathom.ai/external/v1/webhooks/wh-1");
    expect(init).toMatchObject({ method: "DELETE", headers: { "X-Api-Key": "KEY-1" } });
    expect(await find(a)).toBeNull();
  });

  it.each([401, 404])("still disconnects when Fathom answers %i", async (status) => {
    await connect(a);
    fathom.mockResolvedValue(new Response("", { status }));
    await disconnectFathom(server, a.userId);
    expect(await find(a)).toBeNull();
  });

  it("stays connected when Fathom is down, so recordings do not keep arriving unseen", async () => {
    await connect(a);
    fathom.mockResolvedValue(new Response("", { status: 503 }));
    await expect(disconnectFathom(server, a.userId)).rejects.toThrow();
    expect(await find(a)).not.toBeNull();
  });

  it("refreshes every user with their own key, carrying on past a failure", async () => {
    await connect(a, "KEY-A");
    await connect(b, "KEY-B");
    fathom.mockReset().mockImplementation(async (_url, init) =>
      (init?.headers as Record<string, string>)["X-Api-Key"] === "KEY-A"
        ? new Response("", { status: 500 })
        : Response.json({ items: [], next_cursor: null }),
    );
    const result = await refreshAllConnections(server, { log: () => {} });
    expect(result).toEqual({ users: 2, failed: 1 });
    expect(
      fathom.mock.calls.map(([, init]) => (init?.headers as Record<string, string>)["X-Api-Key"]).sort(),
    ).toEqual(["KEY-A", "KEY-B"]);
  });

  it("starts with whoever has waited longest, so nobody is always cut off", async () => {
    await connect(a, "KEY-A");
    await connect(b, "KEY-B");
    const keys = () =>
      fathom.mock.calls
        .filter(([url]) => url.includes("/meetings"))
        .map(([, init]) => (init?.headers as Record<string, string>)["X-Api-Key"]);
    const runOne = () => {
      let started = 0;
      return refreshAllConnections(server, { log: () => {}, outOfTime: () => started++ > 0 });
    };
    await runOne();
    await runOne();
    expect(keys().sort()).toEqual(["KEY-A", "KEY-B"]);
  });
});
