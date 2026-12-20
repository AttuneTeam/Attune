import { NextRequest } from "next/server";
import { startInteractionAnalysis } from "@/lib/ai/process-interaction";
import { createClient } from "@/lib/supabase/server";

export async function POST(request: NextRequest) {
  const { interactionId } = await request.json();
  if (!interactionId)
    return new Response("interactionId required", { status: 400 });

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return new Response("Unauthorized", { status: 401 });

  const analysis = await startInteractionAnalysis(supabase, {
    interactionId,
    managerId: user.id,
  });

  if (analysis.status === "not_found")
    return new Response("Interaction not found", { status: 404 });
  if (analysis.status === "skipped")
    return Response.json({ skipped: true, reason: "insufficient_content" });

  return analysis.result.toUIMessageStreamResponse();
}
