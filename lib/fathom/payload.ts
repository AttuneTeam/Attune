import { z } from "zod";

export type FathomInvitee = { name: string | null; email: string | null };
export type FathomTranscriptLine = {
  speaker: string | null;
  text: string;
  timestamp: string | null;
};
export type FathomActionItem = {
  description: string;
  completed: boolean;
  assigneeEmail: string | null;
};

export type FathomMeeting = {
  recordingId: number;
  title: string | null;
  url: string | null;
  shareUrl: string | null;
  startedAt: string | null;
  endedAt: string | null;
  invitees: FathomInvitee[];
  summaryMarkdown: string | null;
  transcript: FathomTranscriptLine[] | null;
  actionItems: FathomActionItem[];
};

// Every optional field falls back rather than failing: one malformed field
// must not cost us the meeting, because the webhook never fires again.
const text = z.string().nullable().catch(null);
const list = z.array(z.unknown()).nullable().catch(null);

const InviteeSchema = z
  .object({ name: text, email: text })
  // An unreadable invitee is still an attendee. Dropping them could make a
  // group meeting look like a 1:1.
  .catch({ name: null, email: null });

const TranscriptLineSchema = z.object({
  speaker: z.object({ display_name: text }).nullable().catch(null),
  text: z.string(),
  timestamp: text,
});

const ActionItemSchema = z.object({
  description: z.string().trim().min(1),
  completed: z.boolean().catch(false),
  assignee: z.object({ email: text }).nullable().catch(null),
});

const MeetingSchema = z.object({
  recording_id: z.number().int(),
  title: text,
  meeting_title: text,
  url: text,
  share_url: text,
  created_at: text,
  recording_start_time: text,
  recording_end_time: text,
  calendar_invitees: list,
  default_summary: z.object({ markdown_formatted: text }).nullable().catch(null),
  transcript: list,
  action_items: list,
});

function toIso(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Returns null only when there is no usable recording id to store it under. */
export function parseFathomMeeting(input: unknown): FathomMeeting | null {
  const result = MeetingSchema.safeParse(input);
  if (!result.success) return null;
  const m = result.data;

  return {
    recordingId: m.recording_id,
    title: m.meeting_title || m.title,
    url: m.url,
    shareUrl: m.share_url,
    startedAt: toIso(m.recording_start_time) ?? toIso(m.created_at),
    endedAt: toIso(m.recording_end_time),
    invitees: (m.calendar_invitees ?? []).map((i) => InviteeSchema.parse(i)),
    summaryMarkdown: m.default_summary?.markdown_formatted?.trim() || null,
    transcript:
      m.transcript?.flatMap((line) => {
        const parsed = TranscriptLineSchema.safeParse(line);
        if (!parsed.success) return [];
        const { speaker, text: spoken, timestamp } = parsed.data;
        return [{ speaker: speaker?.display_name ?? null, text: spoken, timestamp }];
      }) ?? null,
    actionItems: (m.action_items ?? []).flatMap((item) => {
      const parsed = ActionItemSchema.safeParse(item);
      if (!parsed.success) return [];
      const { description, completed, assignee } = parsed.data;
      return [{ description, completed, assigneeEmail: assignee?.email ?? null }];
    }),
  };
}
