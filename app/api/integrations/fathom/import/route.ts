import { after, NextResponse } from "next/server";
import { errorLabel } from "@/lib/errors";
import { ingestContextFor, loadConnection } from "@/lib/fathom/connections";
import { getServerContext } from "@/lib/fathom/context";
import { backfillMeetings } from "@/lib/fathom/sync";
import { createClient } from "@/lib/supabase/server";

export const maxDuration = 300;
/** Leaves room to finish the 1:1 in progress before maxDuration. */
const STOP_STARTING_AFTER_MS = 200_000;
const IMPORT_WINDOW_MS = 30 * 86_400_000;

/** Imports the signed-in user's last 30 days. Safe to repeat. */
export async function POST() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const server = getServerContext();
    const connection = await loadConnection(server, { managerId: user.id });
    if (!connection) {
      return NextResponse.json({ error: "Connect Fathom first" }, { status: 409 });
    }

    const startedAt = Date.now();
    after(async () => {
      try {
        const counts = await backfillMeetings(ingestContextFor(server, connection), {
          apiKey: connection.apiKey,
          since: new Date(startedAt - IMPORT_WINDOW_MS),
          log: console.info,
          outOfTime: () => Date.now() - startedAt > STOP_STARTING_AFTER_MS,
        });
        console.info(`Fathom import for connection ${connection.id}:`, JSON.stringify(counts));
      } catch (error) {
        console.error(`Fathom import for connection ${connection.id} failed:`, errorLabel(error));
      }
    });
    return NextResponse.json({ started: true }, { status: 202 });
  } catch (error) {
    console.error("Fathom import could not start:", errorLabel(error));
    return NextResponse.json({ error: "Could not start the import" }, { status: 500 });
  }
}
