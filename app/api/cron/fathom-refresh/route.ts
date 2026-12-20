import { createHash, timingSafeEqual } from "node:crypto";
import { errorLabel } from "@/lib/errors";
import { refreshAllConnections } from "@/lib/fathom/connections";
import { getServerContext } from "@/lib/fathom/context";

export const maxDuration = 300;
/** Leaves room to finish the 1:1 in progress before maxDuration. */
const STOP_STARTING_AFTER_MS = 200_000;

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
    const startedAt = Date.now();
    const result = await refreshAllConnections(getServerContext(), {
      outOfTime: () => Date.now() - startedAt > STOP_STARTING_AFTER_MS,
    });
    return Response.json(result);
  } catch (error) {
    console.error("Fathom refresh failed:", errorLabel(error));
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
