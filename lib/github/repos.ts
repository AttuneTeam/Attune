import type { SupabaseClient } from "@supabase/supabase-js";
// Relative, because the MCP server loads this without the @/ alias.
import { errorLabel } from "../errors";
import { fetchRepoActivity, type RepoActivity, type TrackedRepo } from "./activity";
import type { AccessibleRepo } from "./client";
import type { RepoResult } from "./summary";

/** Always names the organisation: the MCP server's client bypasses RLS. */
export async function loadTrackedRepos(
  supabase: SupabaseClient,
  organizationId: string,
): Promise<(TrackedRepo & { accountLogin: string; private: boolean })[]> {
  const { data, error } = await supabase
    .from("github_tracked_repos")
    .select("repo_id, full_name, private, github_installations!inner(installation_id, account_login)")
    .eq("organization_id", organizationId)
    .order("full_name");
  if (error) throw new Error(`Could not load the followed repos (${error.code})`);
  type Row = {
    repo_id: number;
    full_name: string;
    private: boolean;
    github_installations: { installation_id: number; account_login: string };
  };
  return (data as unknown as Row[]).map((row) => ({
    repoId: row.repo_id,
    fullName: row.full_name,
    private: row.private,
    installationId: row.github_installations.installation_id,
    accountLogin: row.github_installations.account_login,
  }));
}

/** One repo failing never hides the others: it is reported by name instead. */
export async function loadActivity(
  repos: TrackedRepo[],
  fetchRepo: (repo: TrackedRepo) => Promise<RepoActivity> = (repo) => fetchRepoActivity(repo),
): Promise<RepoResult[]> {
  return Promise.all(
    repos.map(async (repo) => {
      const { fullName } = repo;
      try {
        return { fullName, activity: await fetchRepo(repo) };
      } catch (error) {
        console.warn("GitHub repo could not be read:", errorLabel(error));
        return { fullName, activity: null };
      }
    }),
  );
}

/** `supabase` must be the service client. `repos` must already be authorised. */
export async function saveTrackedRepos(
  supabase: SupabaseClient,
  organizationId: string,
  repos: AccessibleRepo[],
): Promise<void> {
  const { error } = await supabase.rpc("set_github_tracked_repos", {
    p_organization_id: organizationId,
    p_repos: repos.map((repo) => ({
      installation_id: repo.installationId,
      account_login: repo.accountLogin,
      repo_id: repo.repoId,
      full_name: repo.fullName,
      private: repo.private,
    })),
  });
  if (error) throw new Error(`Could not save the followed repos (${error.code})`);
}

/** Repos matching the old per-person "org or repo" filters. */
export function matchOldFilters(repos: AccessibleRepo[], filters: string[]): number[] {
  const wanted = new Set(filters.map((f) => f.trim().toLowerCase()).filter(Boolean));
  return repos
    .filter(({ fullName }) => {
      const name = fullName.toLowerCase();
      return wanted.has(name) || wanted.has(name.split("/")[0]);
    })
    .map((repo) => repo.repoId);
}
