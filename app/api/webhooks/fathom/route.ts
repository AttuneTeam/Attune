import { after } from "next/server";
import { errorLabel } from "@/lib/errors";
import { getIngestContext, requireEnv } from "@/lib/fathom/context";
import { processMeeting, storeNewMeeting } from "@/lib/fathom/ingest";
import { parseFathomMeeting } from "@/lib/fathom/payload";
import { verifyFathomSignature } from "@/lib/fathom/signature";

// Covers the analysis that runs in after(), not just the response.
export const maxDuration = 300;

/**
 * Fathom's "new meeting content ready" webhook. There is no user session here:
 * the signature is the only authentication. Log ids and statuses only.
 */
export async function POST(request: Request) {
  const webhookId = request.headers.get("webhook-id");
  try {
    const rawBody = Buffer.from(await request.arrayBuffer());
    const verification = verifyFathomSignature({
      id: webhookId,
      timestamp: request.headers.get("webhook-timestamp"),
      signature: request.headers.get("webhook-signature"),
      rawBody,
      secret: requireEnv("FATHOM_WEBHOOK_SECRET"),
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

    const ctx = await getIngestContext();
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
