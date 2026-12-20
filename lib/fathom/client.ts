import { z } from "zod";

const BASE_URL = "https://api.fathom.ai/external/v1";
const MAX_RETRIES = 8;
/** Requests that include summaries or transcripts are limited to 30 a minute. */
const HEAVY_REQUEST_INTERVAL_MS = 2000;

type Sleep = (ms: number) => Promise<void>;
const defaultSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fathom documents Retry-After in seconds but not the unit of RateLimit-Reset,
 * so the latter is read as an epoch time only when it is far too large to be
 * a duration.
 */
export function retryDelayMs(headers: Headers, nowMs = Date.now()): number {
  const read = (name: string) => {
    const value = headers.get(name);
    return value !== null && /^\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : null;
  };
  let seconds = read("Retry-After") ?? read("RateLimit-Reset") ?? 60;
  if (seconds > 1_000_000_000) seconds -= nowMs / 1000;
  return Math.max(1000, Math.ceil(seconds * 1000));
}

export class FathomApiError extends Error {
  constructor(readonly statusCode: number) {
    // Status only: an error body could echo meeting content.
    super(`Fathom API request failed (${statusCode})`);
    this.name = "FathomApiError";
  }
}

async function request(url: URL, init: RequestInit, sleep: Sleep): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url.href, init);
    if (response.ok) return response.status === 204 ? null : response.json();
    if (response.status !== 429 || attempt === MAX_RETRIES) {
      throw new FathomApiError(response.status);
    }
    await sleep(retryDelayMs(response.headers));
  }
}

const PageSchema = z.object({
  items: z.array(z.unknown()),
  next_cursor: z.string().nullish(),
});

type ListOptions = {
  apiKey: string;
  createdAfter: string;
  recordedBy: string;
  sleep?: Sleep;
};

/** Yields one page of raw meetings at a time, with their full content. */
export async function* listMeetings({
  apiKey,
  createdAfter,
  recordedBy,
  sleep = defaultSleep,
}: ListOptions): AsyncGenerator<unknown[]> {
  const url = new URL(`${BASE_URL}/meetings`);
  url.searchParams.set("created_after", createdAfter);
  url.searchParams.set("recorded_by[]", recordedBy);
  url.searchParams.set("include_transcript", "true");
  url.searchParams.set("include_summary", "true");
  url.searchParams.set("include_action_items", "true");

  const seen = new Set<string>();
  while (true) {
    const page = PageSchema.parse(
      await request(url, { headers: { "X-Api-Key": apiKey } }, sleep),
    );
    yield page.items;
    if (!page.next_cursor) return;
    if (seen.has(page.next_cursor)) throw new Error("Fathom API repeated a page cursor");
    seen.add(page.next_cursor);
    url.searchParams.set("cursor", page.next_cursor);
    await sleep(HEAVY_REQUEST_INTERVAL_MS);
  }
}

export async function createWebhook({
  apiKey,
  destinationUrl,
}: {
  apiKey: string;
  destinationUrl: string;
}): Promise<{ id: string; secret: string }> {
  const body = await request(
    new URL(`${BASE_URL}/webhooks`),
    {
      method: "POST",
      headers: { "X-Api-Key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        destination_url: destinationUrl,
        triggered_for: ["my_recordings"],
        include_transcript: true,
        include_summary: true,
        include_action_items: true,
      }),
    },
    defaultSleep,
  );
  return z.object({ id: z.string(), secret: z.string() }).parse(body);
}

export async function deleteWebhook({
  apiKey,
  webhookId,
}: {
  apiKey: string;
  webhookId: string;
}): Promise<void> {
  await request(
    new URL(`${BASE_URL}/webhooks/${encodeURIComponent(webhookId)}`),
    { method: "DELETE", headers: { "X-Api-Key": apiKey } },
    defaultSleep,
  );
}
