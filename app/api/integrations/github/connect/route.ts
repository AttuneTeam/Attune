import { NextRequest, NextResponse } from "next/server";
import { getGitHubActor } from "@/lib/github/actor";
import { cookieKey, getGitHubConfig } from "@/lib/github/config";
import {
  cookieOptions,
  createState,
  seal,
  STATE_COOKIE,
  STATE_MAX_AGE,
} from "@/lib/github/session";

/** Sends the browser to GitHub: to sign in, or with ?install=1 to add an account. */
export async function GET(request: NextRequest) {
  const actor = await getGitHubActor();
  if (!actor) return NextResponse.redirect(new URL("/login", request.url));
  const config = getGitHubConfig();
  if (!config || !actor.isOwner) {
    return NextResponse.redirect(new URL("/account?github=error", request.url));
  }

  const state = createState();
  const install = request.nextUrl.searchParams.get("install") === "1";
  const target = new URL(
    install
      ? `https://github.com/apps/${encodeURIComponent(config.slug)}/installations/new`
      : "https://github.com/login/oauth/authorize",
  );
  target.searchParams.set("state", state);
  if (!install) target.searchParams.set("client_id", config.clientId);

  const response = NextResponse.redirect(target);
  response.cookies.set(
    STATE_COOKIE,
    seal(state, actor.userId, cookieKey(config), STATE_MAX_AGE),
    cookieOptions(STATE_MAX_AGE),
  );
  return response;
}
