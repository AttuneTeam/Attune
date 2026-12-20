/**
 * Imports a user's past Fathom meetings, for longer periods than the account
 * page's "Import last 30 days". They must have connected Fathom first. Safe to
 * re-run: a meeting that failed part-way is picked up again.
 *
 *   npm run fathom:backfill -- --user me@example.com --since 2026-01-01 [--member person@example.com]
 */
import { ingestContextFor, loadConnection } from "@/lib/fathom/connections";
import { findUserId, getServerContext, requireEnv } from "@/lib/fathom/context";
import { backfillMeetings, parseBackfillArgs } from "@/lib/fathom/sync";

async function main() {
  const { user, since, member } = parseBackfillArgs(process.argv.slice(2));
  requireEnv("OPENAI_API_KEY");
  // Which database this writes to depends on the env file, so say so.
  console.log(`Database: ${new URL(requireEnv("NEXT_PUBLIC_SUPABASE_URL")).host}`);
  const server = getServerContext();
  const managerId = await findUserId(server.supabase, user);
  const connection = await loadConnection(server, { managerId });
  if (!connection) throw new Error("That user has not connected Fathom on their account page");

  const counts = await backfillMeetings(ingestContextFor(server, connection), {
    apiKey: connection.apiKey,
    since,
    member,
  });
  console.log("Done:", counts);
  if (counts.failed > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Backfill failed");
  process.exitCode = 1;
});
