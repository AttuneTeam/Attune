/**
 * Imports past Fathom meetings. Safe to re-run: meetings are keyed on their
 * recording id, and one that failed part-way is picked up again.
 *
 *   npm run fathom:backfill -- --since 2026-01-01 [--member person@example.com]
 */
import { getIngestContext, requireEnv } from "@/lib/fathom/context";
import { backfillMeetings, parseBackfillArgs } from "@/lib/fathom/sync";

async function main() {
  const options = parseBackfillArgs(process.argv.slice(2));
  const apiKey = requireEnv("FATHOM_API_KEY");
  requireEnv("OPENAI_API_KEY");
  // Which database this writes to depends on the env file, so say so.
  console.log(`Database: ${new URL(requireEnv("NEXT_PUBLIC_SUPABASE_URL")).host}`);
  const counts = await backfillMeetings(await getIngestContext(), { apiKey, ...options });
  console.log("Done:", counts);
  if (counts.failed > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Backfill failed");
  process.exitCode = 1;
});
