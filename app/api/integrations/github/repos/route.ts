import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { errorLabel } from "@/lib/errors";
import { getGitHubActor, type GitHubActor } from "@/lib/github/actor";
import { GitHubApiError, listAccessible } from "@/lib/github/client";
import { cookieKey, getGitHubConfig, MAX_TRACKED_REPOS } from "@/lib/github/config";
import { loadTrackedRepos, matchOldFilters, saveTrackedRepos } from "@/lib/github/repos";
import { TOKEN_COOKIE, unseal } from "@/lib/github/session";
import { getServiceClient } from "@/lib/github/service";

const SaveSchema = z.object({
  repoIds: z.array(z.number().int().positive()).max(MAX_TRACKED_REPOS),
});

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

type Authorised = { actor: GitHubActor; token: string };

async function authorise(
  request: NextRequest,
): Promise<Authorised | { response: NextResponse }> {
  const actor = await getGitHubActor();
  if (!actor) return { response: fail("Unauthorized", 401) };
  if (!actor.isOwner) {
    return { response: fail("Only an organisation owner can choose repos", 403) };
  }
  const config = getGitHubConfig();
  if (!config) return { response: fail("GitHub is not set up on this server", 503) };
  const sealed = request.cookies.get(TOKEN_COOKIE)?.value;
  const token = unseal(sealed, actor.userId, cookieKey(config));
  // 428 tells the page to send the person through GitHub again.
  if (!token) return { response: fail("Sign in to GitHub again", 428) };
  return { actor, token };
}

function githubFailure(action: string, error: unknown) {
  console.error(`GitHub ${action} failed:`, errorLabel(error));
  if (error instanceof GitHubApiError && error.statusCode === 401) {
    return fail("Sign in to GitHub again", 428);
  }
  return fail(`Could not ${action}. Try again in a moment.`, 502);
}

export async function GET(request: NextRequest) {
  const auth = await authorise(request);
  if ("response" in auth) return auth.response;
  const { actor, token } = auth;
  try {
    const [{ installations, repos }, tracked] = await Promise.all([
      listAccessible(token),
      loadTrackedRepos(actor.supabase, actor.organizationId),
    ]);

    let suggested: number[] = [];
    if (tracked.length === 0) {
      const { data } = await actor.supabase
        .from("team_member_integrations")
        .select("config")
        .eq("organization_id", actor.organizationId)
        .eq("provider", "github");
      const filters = (data ?? []).map(
        (row: { config: Record<string, string> | null }) => row.config?.repo ?? "",
      );
      suggested = matchOldFilters(repos, filters).slice(0, MAX_TRACKED_REPOS);
    }

    const accessible = new Set(repos.map((repo) => repo.repoId));
    return NextResponse.json({
      hasInstallation: installations.length > 0,
      // Another owner may follow repos this one cannot open. Show them, so
      // saving does not drop them unnoticed.
      repos: [...repos, ...tracked.filter((repo) => !accessible.has(repo.repoId))].map(
        ({ repoId, fullName, accountLogin, private: isPrivate }) => ({
          repoId,
          fullName,
          accountLogin,
          private: isPrivate,
        }),
      ),
      selected: tracked.length > 0 ? tracked.map((repo) => repo.repoId) : suggested,
      isSuggestion: suggested.length > 0,
    });
  } catch (error) {
    return githubFailure("list your repos", error);
  }
}

export async function PUT(request: NextRequest) {
  const auth = await authorise(request);
  if ("response" in auth) return auth.response;
  const { actor, token } = auth;
  const parsed = SaveSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(`Choose up to ${MAX_TRACKED_REPOS} repos`, 400);

  try {
    const [{ repos }, tracked] = await Promise.all([
      listAccessible(token),
      loadTrackedRepos(actor.supabase, actor.organizationId),
    ]);
    // Accessible last, so GitHub's current name wins over the stored one.
    const allowed = new Map([...tracked, ...repos].map((repo) => [repo.repoId, repo]));
    const chosen = [...new Set(parsed.data.repoIds)].map((id) => allowed.get(id));
    if (chosen.some((repo) => !repo)) {
      return fail("You no longer have access to one of those repos. Reload and try again.", 403);
    }
    await saveTrackedRepos(
      getServiceClient(),
      actor.organizationId,
      chosen.filter((repo) => repo !== undefined),
    );
    return NextResponse.json({ followed: chosen.length });
  } catch (error) {
    return githubFailure("save your repos", error);
  }
}
