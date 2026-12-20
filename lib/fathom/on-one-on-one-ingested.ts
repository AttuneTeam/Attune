import { markdownToTiptapJson } from "@/lib/ai/markdownToTiptap";
import { startInteractionAnalysis } from "@/lib/ai/process-interaction";
import { decryptText } from "./encryption";
import type { IngestContext } from "./ingest";

/**
 * The one entry point for analysing an ingested 1:1. It runs the same analysis
 * as the "Process" button, and rejects if that did not finish.
 *
 * Only Fathom's summary is analysed. The transcript is never sent to the AI
 * provider.
 */
export async function onOneOnOneIngested(
  ctx: IngestContext,
  meetingId: string,
  options: {
    allowEscalation?: boolean;
    /** A newer summary than the stored one, during a refresh. */
    summary?: string;
  } = {},
): Promise<void> {
  const { data: meeting } = await ctx.supabase
    .from("fathom_meetings")
    .select("summary_encrypted, interaction_id")
    .eq("id", meetingId)
    .eq("manager_id", ctx.managerId)
    .single();
  if (!meeting?.interaction_id) throw new Error("Meeting has no linked interaction");

  const summary =
    options.summary ??
    (meeting.summary_encrypted && decryptText(meeting.summary_encrypted, ctx.encryptionKey));

  const analysis = await startInteractionAnalysis(ctx.supabase, {
    interactionId: meeting.interaction_id,
    managerId: ctx.managerId,
    allowEscalation: options.allowEscalation ?? true,
    extraNotes: summary ? markdownToTiptapJson(summary) : undefined,
  });
  if (analysis.status === "not_found") throw new Error("Interaction not found for analysis");
  if (analysis.status === "started") await analysis.settle();
}
