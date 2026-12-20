import { parseArgs } from "node:util";
import { errorLabel } from "@/lib/errors";
import { listMeetings } from "./client";
import { processMeeting, syncMeeting, type IngestContext } from "./ingest";
import { normaliseEmail } from "./matching";
import { parseFathomMeeting } from "./payload";
import { separateOlderImports } from "./separate";

const REFRESH_WINDOW_MS = 7 * 86_400_000;

type SyncOptions = {
  apiKey: string;
  sleep?: (ms: number) => Promise<void>;
  /** Receives ids, counts and statuses only. Never meeting content. */
  log?: (line: string) => void;
  /** Once true, no further meeting is started. The rest wait for the next run. */
  outOfTime?: () => boolean;
};

async function syncSince(
  ctx: IngestContext,
  {
    apiKey,
    since,
    member,
    onlyExisting = false,
    sleep,
    log = console.log,
    outOfTime = () => false,
  }: SyncOptions & { since: Date; member?: string; onlyExisting?: boolean },
) {
  const counts = {
    fetched: 0,
    matched: 0,
    unmatched: 0,
    refreshed: 0,
    unchanged: 0,
    ignored: 0,
    notReady: 0,
    skipped: 0,
    deferred: 0,
    separated: 0,
    failed: 0,
  };
  // Not limited to the period asked for: every older import should be tidied.
  const older = await separateOlderImports(ctx, { log, outOfTime });
  counts.separated = older.separated;
  counts.failed += older.failed;

  const pending: Array<{ id: string; startedAt: string }> = [];
  const wanted = normaliseEmail(member ?? null);

  const pages = listMeetings({
    apiKey,
    createdAfter: since.toISOString(),
    recordedBy: ctx.ownerEmail,
    sleep,
  });
  for await (const page of pages) {
    for (const raw of page) {
      counts.fetched++;
      const meeting = parseFathomMeeting(raw);
      if (!meeting) {
        counts.failed++;
        log("Skipped a meeting with no readable recording id");
        continue;
      }
      // Fathom can only filter invitees by domain, so this happens here.
      if (wanted && !meeting.invitees.some((i) => normaliseEmail(i.email) === wanted)) continue;
      try {
        const { id, outcome } = await syncMeeting(ctx, meeting, raw, { onlyExisting });
        if (outcome === "pending" && id) pending.push({ id, startedAt: meeting.startedAt ?? "" });
        else if (outcome !== "pending") counts[outcome]++;
      } catch (error) {
        counts.failed++;
        log(`Recording ${meeting.recordingId}: failed to store, ${errorLabel(error)}`);
      }
    }
    log(`Fetched ${counts.fetched} meetings so far`);
  }

  // Oldest first, so that personas and trends build up in the order things happened.
  pending.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  for (const [index, { id }] of pending.entries()) {
    if (outOfTime()) {
      counts.deferred = pending.length - index;
      break;
    }
    try {
      const outcome = await processMeeting(ctx, id, { allowEscalation: false });
      counts[outcome]++;
      log(`Meeting ${id}: ${outcome}`);
    } catch (error) {
      counts.failed++;
      log(`Meeting ${id}: failed to process, ${errorLabel(error)}`);
    }
  }
  return counts;
}

export function backfillMeetings(
  ctx: IngestContext,
  options: SyncOptions & { since: Date; member?: string },
) {
  return syncSince(ctx, options);
}

/** Picks up edits made in Fathom, because its webhook only ever fires once. */
export function refreshRecentMeetings(ctx: IngestContext, options: SyncOptions) {
  return syncSince(ctx, {
    ...options,
    since: new Date(Date.now() - REFRESH_WINDOW_MS),
    onlyExisting: true,
  });
}

const BACKFILL_USAGE =
  "Usage: npm run fathom:backfill -- --user <email> --since <YYYY-MM-DD> [--member <email>]";

export function parseBackfillArgs(args: string[]): {
  user: string;
  since: Date;
  member?: string;
} {
  const { values } = parseArgs({
    args,
    options: {
      user: { type: "string" },
      since: { type: "string" },
      member: { type: "string" },
    },
  });
  if (!values.user) throw new Error(BACKFILL_USAGE);
  const since = new Date(`${values.since}T00:00:00.000Z`);
  // The round trip rejects dates like 31 February, which Date rolls forward.
  if (Number.isNaN(since.getTime()) || since.toISOString().slice(0, 10) !== values.since) {
    throw new Error(BACKFILL_USAGE);
  }
  return { user: values.user, since, member: values.member };
}
