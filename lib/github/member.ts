import type { SupabaseClient } from "@supabase/supabase-js";
import { personActivity, type RepoResult } from "./summary";

const MAX_EVENTS = 10;

/** The answer both assistants give for "what has X been doing on GitHub?". */
export async function describeMemberActivity(
  supabase: SupabaseClient,
  member: { id: string; name: string; organization_id: string },
  load: (supabase: SupabaseClient, organizationId: string) => Promise<RepoResult[] | null>,
) {
  const { data } = await supabase
    .from("team_member_integrations")
    .select("handle")
    .eq("member_id", member.id)
    .eq("provider", "github")
    .limit(1);
  const handle = (data?.[0] as { handle: string } | undefined)?.handle;
  if (!handle) {
    return {
      error: `No GitHub username is set for ${member.name}. The manager can add it in the team member's profile.`,
    };
  }

  const results = await load(supabase, member.organization_id);
  if (!results) {
    return {
      error: "This organisation does not follow any GitHub repos. Connect GitHub on the account page.",
    };
  }

  const { events, openPullRequests, unavailable } = personActivity(results, handle);
  return {
    member_name: member.name,
    github_handle: handle,
    period: "last 30 days, in the repos this organisation follows",
    activity: events
      .slice(0, MAX_EVENTS)
      .map(({ kind, title, url, repo, at }) => ({ kind, title, url, repo, date: at })),
    open_pull_requests: openPullRequests
      .slice(0, MAX_EVENTS)
      .map(({ title, url, repo, createdAt }) => ({ title, url, repo, date: createdAt })),
    // Named so that a gap is not reported as inactivity.
    ...(unavailable.length > 0 && { repos_that_failed_to_load: unavailable }),
  };
}
