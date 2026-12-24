import { NextRequest, NextResponse } from "next/server";
import { errorLabel } from "@/lib/errors";
import { getGitHubActor } from "@/lib/github/actor";
import { exchangeCode } from "@/lib/github/client";
import { cookieKey, getGitHubConfig } from "@/lib/github/config";
import {
  cookieOptions,
  sameState,
  seal,
  STATE_COOKIE,
  TOKEN_COOKIE,
  TOKEN_MAX_AGE,
  unseal,
} from "@/lib/github/session";

/**
 * Where GitHub returns to after signing in or installing the app. The
 * installation_id it adds is ignored: anyone can put any number there. What the
 * person can reach is asked of GitHub instead, using their own token.
 */
export async function GET(request: NextRequest) {
  const finish = (result: "choose" | "pending" | "error") => {
    const response = NextResponse.redirect(new URL(`/account?github=${result}`, request.url));
    response.cookies.set(STATE_COOKIE, "", cookieOptions(0));
    return response;
  };

  const actor = await getGitHubActor();
  if (!actor) return NextResponse.redirect(new URL("/login", request.url));
  const config = getGitHubConfig();
  if (!config || !actor.isOwner) return finish("error");

  const params = request.nextUrl.searchParams;
  const key = cookieKey(config);
  const expected = unseal(request.cookies.get(STATE_COOKIE)?.value, actor.userId, key);
  if (!sameState(expected, params.get("state"))) return finish("error");

  const code = params.get("code");
  // Someone who cannot install apps on an organisation can only ask its admin.
  if (!code) return finish(params.get("setup_action") === "request" ? "pending" : "error");

  try {
    const { token, expiresIn } = await exchangeCode(config, code);
    const maxAge = Math.min(expiresIn ?? TOKEN_MAX_AGE, TOKEN_MAX_AGE);
    const response = finish(params.get("setup_action") === "request" ? "pending" : "choose");
    response.cookies.set(
      TOKEN_COOKIE,
      seal(token, actor.userId, key, maxAge),
      cookieOptions(maxAge),
    );
    return response;
  } catch (error) {
    console.error("GitHub sign-in failed:", errorLabel(error));
    return finish("error");
  }
}
