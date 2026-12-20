import type { SupabaseClient } from "@supabase/supabase-js";
import { errorLabel } from "@/lib/errors";
import { requireEnv } from "./context";
import { decryptText, parseEncryptionKey } from "./encryption";
import { unwrap } from "./unwrap";

/** What the manager sees of a recording on its interaction. */
export type FathomRecording = { id: string; url: string | null; summary: string | null };

/**
 * Pass the signed-in user's own client: its access rules, as well as the
 * filter here, limit this to the manager who recorded the meeting.
 */
export async function loadFathomRecordings(
  supabase: SupabaseClient,
  { interactionId, managerId }: { interactionId: string; managerId: string },
): Promise<FathomRecording[]> {
  try {
    const rows =
      unwrap(
        await supabase
          .from("fathom_meetings")
          .select("id, url, share_url, summary_encrypted")
          .eq("interaction_id", interactionId)
          .eq("manager_id", managerId)
          .order("started_at"),
        "load recordings",
      ) ?? [];
    return rows.map((row) => ({
      id: row.id,
      url: [row.url, row.share_url].find((url) => url?.startsWith("https://")) ?? null,
      summary: readSummary(row),
    }));
  } catch (error) {
    // The rest of the interaction is still worth showing.
    console.error(`Recordings of interaction ${interactionId} not loaded:`, errorLabel(error));
    return [];
  }
}

function readSummary(row: { id: string; summary_encrypted: string | null }): string | null {
  if (!row.summary_encrypted) return null;
  try {
    const key = parseEncryptionKey(requireEnv("FATHOM_ENCRYPTION_KEY"));
    return decryptText(row.summary_encrypted, key);
  } catch (error) {
    console.error(`Fathom meeting ${row.id}: summary not readable:`, errorLabel(error));
    return null;
  }
}
