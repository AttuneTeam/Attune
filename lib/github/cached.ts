import { unstable_cache } from "next/cache";
import { fetchRepoActivity } from "./activity";
import { loadActivity, loadTrackedRepos } from "./repos";
import type { SupabaseClient } from "@supabase/supabase-js";

// `use cache` would need Cache Components turned on for the whole app. Errors
// are not cached, so a repo that failed is retried on the next load. Callers
// only reach this for repos their organisation follows.
const fetchCached = unstable_cache(
  (repoId: number, fullName: string, installationId: number) =>
    fetchRepoActivity({ repoId, fullName, installationId }),
  ["github-repo-activity-v1"],
  { revalidate: 15 * 60 },
);

/** Null when the organisation follows no repos. Next.js only. */
export async function loadOrganizationActivity(supabase: SupabaseClient, organizationId: string) {
  const repos = await loadTrackedRepos(supabase, organizationId);
  if (repos.length === 0) return null;
  return loadActivity(repos, (r) => fetchCached(r.repoId, r.fullName, r.installationId));
}
