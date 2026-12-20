import { isDeepStrictEqual } from "node:util";
import type { SupabaseClient } from "@supabase/supabase-js";
import { markdownToTiptapJson } from "@/lib/ai/markdownToTiptap";
import { extractPlainText } from "@/lib/ai/prompts";
import type { FathomMeetingRow, Json } from "@/lib/supabase/types";
import { decryptText, encryptText } from "./encryption";
import { matchOneOnOne, normaliseEmail, type MatchCandidate } from "./matching";
import { onOneOnOneIngested } from "./on-one-on-one-ingested";
import type { FathomActionItem, FathomMeeting } from "./payload";

export type IngestContext = {
  /** Service-role client: there is no user session behind a webhook or script. */
  supabase: SupabaseClient;
  managerId: string;
  ownerEmail: string;
  encryptionKey: Buffer;
};

const UNIQUE_VIOLATION = "23505";
/** A claim older than this belongs to a worker that died. */
const CLAIM_TIMEOUT_MS = 10 * 60_000;
const SAME_DAY_MS = 12 * 60 * 60_000;
/** How long to wait for Fathom to finish a recording before taking it as it is. */
const UNFINISHED_WINDOW_MS = 24 * 60 * 60_000;

type DbResult<T> = { data: T; error: { code?: string } | null };

/** Database messages can quote row values, so only the code is passed on. */
function unwrap<T>({ data, error }: DbResult<T>, action: string): T {
  if (error) throw new Error(`Could not ${action} (${error.code ?? "no code"})`);
  return data;
}

function contentColumns(ctx: IngestContext, meeting: FathomMeeting, raw: unknown) {
  const encrypt = (value: string) => encryptText(value, ctx.encryptionKey);
  return {
    title: meeting.title,
    started_at: meeting.startedAt,
    ended_at: meeting.endedAt,
    url: meeting.url,
    share_url: meeting.shareUrl,
    invitees: meeting.invitees,
    summary_encrypted: meeting.summaryMarkdown && encrypt(meeting.summaryMarkdown),
    transcript_encrypted: meeting.transcript && encrypt(JSON.stringify(meeting.transcript)),
    action_items_encrypted: encrypt(JSON.stringify(meeting.actionItems)),
    payload_encrypted: encrypt(JSON.stringify(raw)),
  };
}

/** Returns null if this webhook or recording is already stored. */
export async function storeNewMeeting(
  ctx: IngestContext,
  meeting: FathomMeeting,
  raw: unknown,
  webhookId: string | null,
): Promise<string | null> {
  const result = await ctx.supabase
    .from("fathom_meetings")
    .insert({
      recording_id: meeting.recordingId,
      webhook_id: webhookId,
      manager_id: ctx.managerId,
      ...contentColumns(ctx, meeting, raw),
    })
    .select("id")
    .single();
  if (result.error?.code === UNIQUE_VIOLATION) return null;
  return unwrap(result, "store the meeting")!.id;
}

async function updateMeeting(ctx: IngestContext, id: string, values: Partial<FathomMeetingRow>) {
  unwrap(
    await ctx.supabase.from("fathom_meetings").update(values).eq("id", id),
    "update the meeting",
  );
}

async function claim(ctx: IngestContext, id: string): Promise<FathomMeetingRow | null> {
  const expired = new Date(Date.now() - CLAIM_TIMEOUT_MS).toISOString();
  return unwrap(
    await ctx.supabase
      .from("fathom_meetings")
      .update({ processing_started_at: new Date().toISOString() })
      .eq("id", id)
      .eq("manager_id", ctx.managerId)
      .neq("status", "ignored")
      .is("processed_at", null)
      .or(`processing_started_at.is.null,processing_started_at.lt.${expired}`)
      .select("*")
      .maybeSingle(),
    "claim the meeting",
  );
}

/**
 * Limited to organisations the owner belongs to. manager_id alone is not proof:
 * the database lets a user of another organisation create a team member under
 * any manager's id, and a match there would hand them the meeting's summary.
 */
async function loadCandidates(ctx: IngestContext): Promise<MatchCandidate[]> {
  const memberships = unwrap(
    await ctx.supabase
      .from("organization_memberships")
      .select("organization_id, organizations!inner(archived_at)")
      .eq("user_id", ctx.managerId)
      .is("organizations.archived_at", null),
    "load organisations",
  );
  return (
    unwrap(
      await ctx.supabase
        .from("team_members")
        .select("id, email, organization_id")
        .eq("manager_id", ctx.managerId)
        .in(
          "organization_id",
          (memberships ?? []).map((m) => m.organization_id),
        )
        .not("email", "is", null),
      "load team members",
    ) ?? []
  );
}

function durationMinutes(meeting: FathomMeetingRow): number | null {
  if (!meeting.started_at || !meeting.ended_at) return null;
  const minutes = Math.round(
    (Date.parse(meeting.ended_at) - Date.parse(meeting.started_at)) / 60_000,
  );
  return minutes > 0 ? minutes : null;
}

/** The scheduled 1:1 nearest this recording that no other recording has taken. */
async function findPlannedInteraction(
  ctx: IngestContext,
  member: MatchCandidate,
  startedAt: string,
) {
  const start = Date.parse(startedAt);
  const candidates =
    unwrap(
      await ctx.supabase
        .from("interactions")
        .select("id, scheduled_at, raw_json_notes, title, duration_minutes")
        .eq("manager_id", ctx.managerId)
        .eq("participant_id", member.id)
        .eq("organization_id", member.organization_id)
        .eq("type", "scheduled")
        .gte("scheduled_at", new Date(start - SAME_DAY_MS).toISOString())
        .lte("scheduled_at", new Date(start + SAME_DAY_MS).toISOString()),
      "look for a planned 1:1",
    ) ?? [];
  if (candidates.length === 0) return null;

  const taken = unwrap(
    await ctx.supabase
      .from("fathom_meetings")
      .select("interaction_id")
      .in(
        "interaction_id",
        candidates.map((c) => c.id),
      ),
    "check linked meetings",
  );
  const takenIds = new Set((taken ?? []).map((t) => t.interaction_id));
  const distance = (c: { scheduled_at: string }) => Math.abs(Date.parse(c.scheduled_at) - start);
  return (
    candidates.filter((c) => !takenIds.has(c.id)).sort((x, y) => distance(x) - distance(y))[0] ??
    null
  );
}

async function ensureInteraction(
  ctx: IngestContext,
  meeting: FathomMeetingRow,
  member: MatchCandidate,
  summary: string | null,
): Promise<string> {
  if (meeting.interaction_id) return meeting.interaction_id;

  const startedAt = meeting.started_at ?? meeting.created_at;
  const notes = summary ? markdownToTiptapJson(summary) : null;
  const planned = await findPlannedInteraction(ctx, member, startedAt);

  if (planned) {
    unwrap(
      await ctx.supabase
        .from("interactions")
        .update({
          status: "completed",
          title: planned.title ?? meeting.title,
          duration_minutes: planned.duration_minutes ?? durationMinutes(meeting),
          // Only an empty page is filled in. What the manager wrote stays.
          ...(notes && !extractPlainText(planned.raw_json_notes) && { raw_json_notes: notes }),
        })
        .eq("id", planned.id),
      "update the planned 1:1",
    );
    return planned.id;
  }

  const created = unwrap(
    await ctx.supabase
      .from("interactions")
      .insert({
        participant_id: member.id,
        manager_id: ctx.managerId,
        organization_id: member.organization_id,
        scheduled_at: startedAt,
        type: "scheduled",
        status: "completed",
        title: meeting.title,
        duration_minutes: durationMinutes(meeting),
        raw_json_notes: notes,
      })
      .select("id")
      .single(),
    "create the 1:1",
  );
  return created!.id;
}

function storedActionItems(ctx: IngestContext, meeting: FathomMeetingRow): FathomActionItem[] {
  return meeting.action_items_encrypted
    ? JSON.parse(decryptText(meeting.action_items_encrypted, ctx.encryptionKey))
    : [];
}

async function importActionItems(
  ctx: IngestContext,
  items: FathomActionItem[],
  member: MatchCandidate,
  interactionId: string,
) {
  if (items.length === 0) return;

  // A retry must not add them a second time.
  const existing = unwrap(
    await ctx.supabase
      .from("action_items")
      .select("description")
      .eq("interaction_id", interactionId),
    "read action items",
  );
  const known = new Set((existing ?? []).map((item) => item.description));
  const rows = items
    .filter((item) => !known.has(item.description))
    .map((item) => ({
      interaction_id: interactionId,
      user_id: ctx.managerId,
      organization_id: member.organization_id,
      description: item.description,
      status: item.completed ? "done" : "open",
      assignee_id:
        normaliseEmail(item.assigneeEmail) === normaliseEmail(member.email) ? member.id : null,
    }));
  if (rows.length === 0) return;
  unwrap(await ctx.supabase.from("action_items").insert(rows), "save action items");
}

export type ProcessOutcome = "matched" | "unmatched" | "skipped";

/**
 * Matches a stored meeting and, for a 1:1, records and analyses it. Safe to
 * call again after a failure: each step picks up what the last attempt left.
 */
export async function processMeeting(
  ctx: IngestContext,
  meetingId: string,
  options: { allowEscalation?: boolean } = {},
): Promise<ProcessOutcome> {
  const meeting = await claim(ctx, meetingId);
  if (!meeting) return "skipped";

  try {
    const match = matchOneOnOne(meeting.invitees, ctx.ownerEmail, await loadCandidates(ctx));
    if (match.status === "unmatched") {
      await updateMeeting(ctx, meetingId, {
        status: "unmatched",
        processed_at: new Date().toISOString(),
      });
      return "unmatched";
    }

    const { member } = match;
    const summary =
      meeting.summary_encrypted && decryptText(meeting.summary_encrypted, ctx.encryptionKey);
    const interactionId = await ensureInteraction(ctx, meeting, member, summary);
    await updateMeeting(ctx, meetingId, {
      status: "matched",
      member_id: member.id,
      organization_id: member.organization_id,
      interaction_id: interactionId,
    });
    await importActionItems(ctx, storedActionItems(ctx, meeting), member, interactionId);
    await onOneOnOneIngested(ctx, meetingId, options);
    await updateMeeting(ctx, meetingId, { processed_at: new Date().toISOString() });
    return "matched";
  } catch (error) {
    // Release the claim so a re-run need not wait for it to expire.
    await ctx.supabase
      .from("fathom_meetings")
      .update({ processing_started_at: null })
      .eq("id", meetingId);
    throw error;
  }
}

export type SyncResult = {
  id: string | null;
  /** "pending" means the caller should now run processMeeting. */
  outcome: "pending" | "refreshed" | "unchanged" | "ignored" | "notReady";
};

function isUnfinished(meeting: FathomMeeting): boolean {
  if (meeting.summaryMarkdown && meeting.transcript) return false;
  return (
    meeting.startedAt !== null && Date.now() - Date.parse(meeting.startedAt) < UNFINISHED_WINDOW_MS
  );
}

/** Content that has gone missing is not an edit, so what is stored is kept. */
function keepMissingContent(
  content: ReturnType<typeof contentColumns>,
  existing: FathomMeetingRow,
  meeting: FathomMeeting,
  hadActionItems: boolean,
) {
  const lost = {
    summary: !meeting.summaryMarkdown && existing.summary_encrypted !== null,
    transcript: !meeting.transcript && existing.transcript_encrypted !== null,
    actionItems: meeting.actionItems.length === 0 && hadActionItems,
  };
  return {
    ...content,
    ...(lost.summary && { summary_encrypted: existing.summary_encrypted }),
    ...(lost.transcript && { transcript_encrypted: existing.transcript_encrypted }),
    ...(lost.actionItems && { action_items_encrypted: existing.action_items_encrypted }),
    ...(Object.values(lost).some(Boolean) && { payload_encrypted: existing.payload_encrypted }),
  };
}

/** Stores or updates a meeting fetched from the API, keyed on its recording id. */
export async function syncMeeting(
  ctx: IngestContext,
  meeting: FathomMeeting,
  raw: unknown,
  { onlyExisting = false }: { onlyExisting?: boolean } = {},
): Promise<SyncResult> {
  const find = async () =>
    unwrap(
      await ctx.supabase
        .from("fathom_meetings")
        .select("*")
        .eq("recording_id", meeting.recordingId)
        .eq("manager_id", ctx.managerId)
        .maybeSingle(),
      "look up the meeting",
    ) as FathomMeetingRow | null;

  let existing = await find();
  if (!existing) {
    if (onlyExisting) return { id: null, outcome: "ignored" };
    // Storing it now would make the webhook, which brings the finished content,
    // look like a repeat of a recording we already have.
    if (isUnfinished(meeting)) return { id: null, outcome: "notReady" };
    const id = await storeNewMeeting(ctx, meeting, raw, null);
    if (id) return { id, outcome: "pending" };
    // The webhook stored it between the two queries.
    existing = await find();
    if (!existing) throw new Error("Meeting was removed while it was being stored");
  }

  const { id } = existing;
  if (existing.status === "ignored") return { id, outcome: "ignored" };

  const oldItems = storedActionItems(ctx, existing);
  const content = keepMissingContent(
    contentColumns(ctx, meeting, raw),
    existing,
    meeting,
    oldItems.length > 0,
  );
  if (!existing.processed_at || existing.status === "unmatched") {
    await updateMeeting(ctx, id, {
      ...content,
      // Processed before: clear the claim too, or it would block for minutes.
      ...(existing.processed_at && { processed_at: null, processing_started_at: null }),
    });
    return { id, outcome: "pending" };
  }

  const decrypt = (value: string | null) => value && decryptText(value, ctx.encryptionKey);
  const oldSummary = decrypt(existing.summary_encrypted);
  const summaryChanged = !!meeting.summaryMarkdown && oldSummary !== meeting.summaryMarkdown;
  const transcriptChanged =
    !!meeting.transcript &&
    decrypt(existing.transcript_encrypted) !== JSON.stringify(meeting.transcript);
  const oldDescriptions = new Set(oldItems.map((item) => item.description));
  const addedItems = meeting.actionItems.filter((item) => !oldDescriptions.has(item.description));
  if (!summaryChanged && !transcriptChanged && addedItems.length === 0) {
    return { id, outcome: "unchanged" };
  }

  if (addedItems.length > 0 && existing.interaction_id && existing.member_id) {
    const member: MatchCandidate = unwrap(
      await ctx.supabase
        .from("team_members")
        .select("id, email, organization_id")
        .eq("id", existing.member_id)
        .eq("manager_id", ctx.managerId)
        .single(),
      "load the team member",
    )!;
    await importActionItems(ctx, addedItems, member, existing.interaction_id);
  }
  if (summaryChanged && meeting.summaryMarkdown && existing.interaction_id) {
    await refreshNotes(ctx, existing.interaction_id, oldSummary, meeting.summaryMarkdown);
    await onOneOnOneIngested(ctx, id, {
      allowEscalation: false,
      summary: meeting.summaryMarkdown,
    });
  }
  // Last, so that a failure above is still seen as a change next time.
  await updateMeeting(ctx, id, content);
  return { id, outcome: "refreshed" };
}

/** Replaces notes only if they are still exactly what was imported. */
async function refreshNotes(
  ctx: IngestContext,
  interactionId: string,
  oldSummary: string | null,
  newSummary: string,
) {
  const interaction = unwrap(
    await ctx.supabase
      .from("interactions")
      .select("raw_json_notes")
      .eq("id", interactionId)
      .single(),
    "read the 1:1",
  );
  const notes: Json | null = interaction!.raw_json_notes;
  const untouched =
    !extractPlainText(notes) ||
    (oldSummary !== null && isDeepStrictEqual(notes, markdownToTiptapJson(oldSummary)));
  if (!untouched) return;
  unwrap(
    await ctx.supabase
      .from("interactions")
      .update({ raw_json_notes: markdownToTiptapJson(newSummary) })
      .eq("id", interactionId),
    "update the 1:1",
  );
}
