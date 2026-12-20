import { createWebhook, deleteWebhook, listMeetings, retryDelayMs } from "./client";

const page = (items: unknown[], next_cursor: string | null) =>
  new Response(JSON.stringify({ items, next_cursor, limit: 10 }), { status: 200 });
const limited = (headers: Record<string, string>) => new Response("", { status: 429, headers });

describe("Fathom client", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  let sleep: ReturnType<typeof vi.fn<(ms: number) => Promise<void>>>;

  beforeEach(() => {
    fetchSpy = vi.fn();
    sleep = vi.fn(async () => {});
    vi.stubGlobal("fetch", fetchSpy);
  });
  afterEach(() => vi.unstubAllGlobals());

  const collect = async () => {
    const items: unknown[] = [];
    for await (const batch of listMeetings({
      apiKey: "test-key",
      createdAfter: "2026-11-01T00:00:00.000Z",
      recordedBy: "owner@example.test",
      sleep,
    }))
      items.push(...batch);
    return items;
  };
  const requestedUrl = (call: number) => new URL(fetchSpy.mock.calls[call][0] as string);

  it("requests full content with the API key and follows next_cursor to the end", async () => {
    fetchSpy
      .mockResolvedValueOnce(page([{ recording_id: 1 }], "next-page"))
      .mockResolvedValueOnce(page([{ recording_id: 2 }], null));

    expect(await collect()).toEqual([{ recording_id: 1 }, { recording_id: 2 }]);

    const first = requestedUrl(0);
    expect(first.origin + first.pathname).toBe("https://api.fathom.ai/external/v1/meetings");
    expect(Object.fromEntries(first.searchParams)).toEqual({
      created_after: "2026-11-01T00:00:00.000Z",
      "recorded_by[]": "owner@example.test",
      include_transcript: "true",
      include_summary: "true",
      include_action_items: "true",
    });
    expect(fetchSpy.mock.calls[0][1].headers).toEqual({ "X-Api-Key": "test-key" });
    expect(requestedUrl(1).searchParams.get("cursor")).toBe("next-page");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("spaces out pages to stay under 30 heavy requests a minute", async () => {
    fetchSpy.mockResolvedValueOnce(page([], "n")).mockResolvedValueOnce(page([], null));
    await collect();
    expect(sleep.mock.calls).toEqual([[2000]]);
  });

  it("waits out a 429 and retries the same page", async () => {
    fetchSpy
      .mockResolvedValueOnce(limited({ "Retry-After": "7" }))
      .mockResolvedValueOnce(page([{ recording_id: 1 }], null));
    expect(await collect()).toEqual([{ recording_id: 1 }]);
    expect(sleep.mock.calls).toEqual([[7000]]);
    expect(requestedUrl(1).href).toBe(requestedUrl(0).href);
  });

  it("gives up after repeated 429s instead of looping forever", async () => {
    fetchSpy.mockImplementation(async () => limited({ "Retry-After": "1" }));
    await expect(collect()).rejects.toThrow("Fathom API request failed (429)");
    expect(fetchSpy).toHaveBeenCalledTimes(9);
  });

  it("stops if the API repeats a cursor", async () => {
    fetchSpy.mockImplementation(async () => page([], "same"));
    await expect(collect()).rejects.toThrow("Fathom API repeated a page cursor");
  });

  it("reports a failure by status only, never the response body", async () => {
    fetchSpy.mockResolvedValueOnce(new Response("private words", { status: 500 }));
    await expect(collect()).rejects.toThrow(/^Fathom API request failed \(500\)$/);
  });

  it("registers a webhook for the owner's own recordings", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "wh_1", secret: "whsec_x", url: "u" }), { status: 201 }),
    );
    expect(
      await createWebhook({ apiKey: "test-key", destinationUrl: "https://a.test/hook" }),
    ).toEqual({ id: "wh_1", secret: "whsec_x" });
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("https://api.fathom.ai/external/v1/webhooks");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({
      destination_url: "https://a.test/hook",
      triggered_for: ["my_recordings"],
      include_transcript: true,
      include_summary: true,
      include_action_items: true,
    });
  });

  it("deletes a webhook", async () => {
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await deleteWebhook({ apiKey: "test-key", webhookId: "wh/1" });
    expect(fetchSpy.mock.calls[0][0]).toBe("https://api.fathom.ai/external/v1/webhooks/wh%2F1");
    expect(fetchSpy.mock.calls[0][1].method).toBe("DELETE");
  });

  it("exposes the status of a failure, so callers can tell a bad key apart", async () => {
    fetchSpy.mockResolvedValueOnce(new Response("", { status: 401 }));
    await expect(
      createWebhook({ apiKey: "bad", destinationUrl: "https://a.test/hook" }),
    ).rejects.toMatchObject({ statusCode: 401 });
  });
});

describe("retryDelayMs", () => {
  const now = 1_780_000_000_000;
  it.each([
    ["Retry-After first", { "Retry-After": "5", "RateLimit-Reset": "40" }, 5000],
    ["RateLimit-Reset as seconds remaining", { "RateLimit-Reset": "40" }, 40_000],
    ["RateLimit-Reset as an epoch time", { "RateLimit-Reset": "1780000030" }, 30_000],
    ["a minute when no header is sent", {}, 60_000],
    ["a minute when the header is unreadable", { "RateLimit-Reset": "later" }, 60_000],
    ["at least a second", { "Retry-After": "0" }, 1000],
  ])("uses %s", (_label, headers, expected) => {
    expect(retryDelayMs(new Headers(headers as Record<string, string>), now)).toBe(expected);
  });
});
