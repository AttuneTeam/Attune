import { after } from "next/server";
import { z } from "zod";
import { errorLabel } from "@/lib/errors";
import { ingestContextFor, loadConnection } from "@/lib/fathom/connections";
import { getServerContext } from "@/lib/fathom/context";
import { processMeeting, storeNewMeeting } from "@/lib/fathom/ingest";
import { parseFathomMeeting } from "@/lib/fathom/payload";
import { verifyFathomSignature } from "@/lib/fathom/signature";

// Covers the analysis that runs in after(), not just the response.
export const maxDuration = 300;

/**
 * Fathom's "new meeting content ready" webhook, at an address of its own for
 * each connected user. There is no session here: the signature, made with that
 * user's secret, is the only authentication. Log ids and statuses only.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ connectionId: string }> },
) {
  const webhookId = request.headers.get("webhook-id");
  try {
    const { connectionId } = await params;
    const server = getServerContext();
    const connection = z.guid().safeParse(connectionId).success
      ? await loadConnection(server, { id: connectionId })
      : null;
    if (!connection) {
      // The same answer as a bad signature, so addresses cannot be probed.
      console.warn("Fathom webhook rejected: unknown_connection");
      return Response.json({ error: "Invalid signature" }, { status: 401 });
    }

    const rawBody = Buffer.from(await request.arrayBuffer());
    const verification = verifyFathomSignature({
      id: webhookId,
      timestamp: request.headers.get("webhook-timestamp"),
      signature: request.headers.get("webhook-signature"),
      rawBody,
      secret: connection.webhookSecret,
    });
    if (!verification.ok) {
      console.warn("Fathom webhook rejected:", verification.reason);
      return Response.json({ error: "Invalid signature" }, { status: 401 });
    }

    const raw = parseJson(rawBody);
    const meeting = parseFathomMeeting(raw);
    if (!meeting) {
      console.error("Fathom webhook has no readable recording id:", webhookId);
      return Response.json({ error: "Invalid payload" }, { status: 400 });
    }

    const ctx = ingestContextFor(server, connection);
    const meetingId = await storeNewMeeting(ctx, meeting, raw, webhookId);
    if (!meetingId) {
      console.info("Fathom webhook already received:", webhookId);
      return Response.json({ status: "duplicate" });
    }

    after(async () => {
      try {
        const outcome = await processMeeting(ctx, meetingId);
        console.info(`Fathom meeting ${meetingId}: ${outcome}`);
      } catch (error) {
        // The row stays unprocessed; re-running the backfill picks it up.
        console.error(`Fathom meeting ${meetingId} failed to process:`, errorLabel(error));
      }
    });
    return Response.json({ status: "stored" });
  } catch (error) {
    console.error(`Fathom webhook ${webhookId} failed:`, errorLabel(error));
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
}
