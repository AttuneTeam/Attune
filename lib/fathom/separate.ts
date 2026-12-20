import { combineNotes } from "@/lib/ai/combine-notes";
import { embedInteraction } from "@/lib/ai/embeddings";
import { markdownToTiptapJson } from "@/lib/ai/markdownToTiptap";
import { extractPlainText } from "@/lib/ai/prompts";
import { errorLabel } from "@/lib/errors";
import type { FathomMeetingRow, Json } from "@/lib/supabase/types";
import { decryptText } from "./encryption";
import type { IngestContext } from "./ingest";
import type { FathomActionItem } from "./payload";
import { unwrap } from "./unwrap";

type ImportedMeeting = Pick<
  FathomMeetingRow,
  "id" | "summary_encrypted" | "action_items_encrypted"
> & { interaction_id: string };

/**
 * The first version of the import copied Fathom's summary into the notes, and
 * so into search, where the whole organisation could read it. This moves it
 * out again. Each meeting is done once, and retried if any step fails.
 */
export async function separateOlderImports(
  ctx: IngestContext,
  { log, outOfTime }: { log: (line: string) => void; outOfTime: () => boolean },
): Promise<{ separated: number; failed: number }> {
  const meetings = unwrap(
    await ctx.supabase
      .from("fathom_meetings")
      .select("id, interaction_id, summary_encrypted, action_items_encrypted")
      .eq("manager_id", ctx.managerId)
      .eq("notes_separated", false)
      .not("interaction_id", "is", null),
    "list older imports",
  ) as ImportedMeeting[] | null;

  const counts = { separated: 0, failed: 0 };
  for (const meeting of meetings ?? []) {
    if (outOfTime()) break;
    try {
      await separate(ctx, meeting);
      counts.separated++;
    } catch (error) {
      counts.failed++;
      log(`Meeting ${meeting.id}: failed to separate, ${errorLabel(error)}`);
    }
  }
  return counts;
}

async function separate(ctx: IngestContext, meeting: ImportedMeeting) {
  const { supabase, encryptionKey } = ctx;
  const interactionId = meeting.interaction_id;
  const interaction = unwrap(
    await supabase
      .from("interactions")
      .select("raw_json_notes, ai_summary, organization_id")
      .eq("id", interactionId)
      .eq("manager_id", ctx.managerId)
      .single(),
    "read the 1:1",
  )!;

  let notes: Json | null = interaction.raw_json_notes;
  if (notes && meeting.summary_encrypted) {
    const summary = markdownToTiptapJson(decryptText(meeting.summary_encrypted, encryptionKey));
    // Compared as text, because the editor may have saved it in another shape.
    if (extractPlainText(notes) === extractPlainText(summary)) {
      notes = null;
      unwrap(
        await supabase
          .from("interactions")
          .update({ raw_json_notes: null })
          .eq("id", interactionId),
        "clear the copied notes",
      );
    }
  }

  await labelActionItems(ctx, meeting);

  unwrap(
    await supabase.from("embeddings").delete().eq("interaction_id", interactionId),
    "remove the summary from search",
  );
  const analysis = interaction.ai_summary && markdownToTiptapJson(interaction.ai_summary);
  if (notes || analysis) {
    await embedInteraction(interactionId, combineNotes(notes, analysis || undefined), {
      supabase,
      organizationId: interaction.organization_id,
    });
  }

  unwrap(
    await supabase.from("fathom_meetings").update({ notes_separated: true }).eq("id", meeting.id),
    "update the meeting",
  );
}

async function labelActionItems(ctx: IngestContext, meeting: ImportedMeeting) {
  if (!meeting.action_items_encrypted) return;
  const imported: FathomActionItem[] = JSON.parse(
    decryptText(meeting.action_items_encrypted, ctx.encryptionKey),
  );
  const descriptions = new Set(imported.map((item) => item.description));
  const items = unwrap(
    await ctx.supabase
      .from("action_items")
      .select("id, description")
      .eq("interaction_id", meeting.interaction_id),
    "read action items",
  );
  const ids = (items ?? []).filter((i) => descriptions.has(i.description)).map((i) => i.id);
  if (ids.length === 0) return;
  unwrap(
    await ctx.supabase.from("action_items").update({ source: "fathom" }).in("id", ids),
    "label action items",
  );
}
