import { NextResponse } from "next/server";
import { errorLabel } from "@/lib/errors";
import { getGitHubActor } from "@/lib/github/actor";
import { saveTrackedRepos } from "@/lib/github/repos";
import { getServiceClient } from "@/lib/github/service";
import { cookieOptions, TOKEN_COOKIE } from "@/lib/github/session";

/**
 * Stops following every repo in this organisation. The app stays installed on
 * GitHub, because the person's other organisations may be using it.
 */
export async function DELETE() {
  const actor = await getGitHubActor();
  if (!actor) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!actor.isOwner) {
    return NextResponse.json(
      { error: "Only an organisation owner can disconnect GitHub" },
      { status: 403 },
    );
  }
  try {
    await saveTrackedRepos(getServiceClient(), actor.organizationId, []);
    const response = NextResponse.json({ connected: false });
    response.cookies.set(TOKEN_COOKIE, "", cookieOptions(0));
    return response;
  } catch (error) {
    console.error("GitHub disconnect failed:", errorLabel(error));
    return NextResponse.json({ error: "Could not disconnect GitHub" }, { status: 502 });
  }
}
