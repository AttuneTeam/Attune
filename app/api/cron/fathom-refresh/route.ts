import { createHash, timingSafeEqual } from "node:crypto";
import { errorLabel } from "@/lib/errors";
import { getIngestContext, requireEnv } from "@/lib/fathom/context";
import { refreshRecentMeetings } from "@/lib/fathom/sync";

export const maxDuration = 300;

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Called nightly by Vercel Cron (vercel.json), which sends CRON_SECRET. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const authorization = request.headers.get("authorization") ?? "";
  if (!secret || !timingSafeEqual(digest(authorization), digest(`Bearer ${secret}`))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (process.env.FATHOM_REFRESH_ENABLED !== "true") return Response.json({ disabled: true });

  try {
    const counts = await refreshRecentMeetings(await getIngestContext(), {
      apiKey: requireEnv("FATHOM_API_KEY"),
    });
    return Response.json(counts);
  } catch (error) {
    console.error("Fathom refresh failed:", errorLabel(error));
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
