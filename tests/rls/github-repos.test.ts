import type { AccessibleRepo } from "@/lib/github/client";
import { loadTrackedRepos, saveTrackedRepos } from "@/lib/github/repos";
import { adminClient, createTenant, isStackAvailable, SKIP_MESSAGE, type Tenant } from "./harness";

const suite = isStackAvailable() ? describe : describe.skip;
if (!isStackAvailable()) console.warn(SKIP_MESSAGE);

const repo = (repoId: number, installationId: number, fullName = `acme/r${repoId}`): AccessibleRepo => ({
  repoId,
  installationId,
  fullName,
  accountLogin: `account-${installationId}`,
  private: true,
});

suite("GitHub repos", () => {
  let a: Tenant;
  let b: Tenant;
  let orgA: string;
  let orgB: string;
  const admin = adminClient();

  const organizationOf = async (tenant: Tenant) => {
    const { data } = await tenant.client.rpc("current_organization_id");
    return data as string;
  };

  beforeAll(async () => {
    a = await createTenant("gh-a");
    b = await createTenant("gh-b");
    [orgA, orgB] = await Promise.all([organizationOf(a), organizationOf(b)]);
  });
  afterAll(async () => {
    await a?.destroy();
    await b?.destroy();
  });
  beforeEach(async () => {
    await saveTrackedRepos(admin, orgA, [repo(1, 10), repo(2, 10), repo(3, 11)]);
    await saveTrackedRepos(admin, orgB, [repo(1, 10)]);
  });

  it("shows each organisation only its own repos, even when both follow the same one", async () => {
    expect((await loadTrackedRepos(a.client, orgA)).map((r) => r.repoId)).toEqual([1, 2, 3]);
    expect((await loadTrackedRepos(b.client, orgB)).map((r) => r.repoId)).toEqual([1]);
    expect(await loadTrackedRepos(a.client, orgB)).toEqual([]);
    expect(await loadTrackedRepos(b.client, orgA)).toEqual([]);
    const { data } = await b.client.from("github_installations").select("organization_id");
    expect(data).toEqual([{ organization_id: orgB }]);
  });

  it("gives signed-in users no way to write, even in their own organisation", async () => {
    const denied = await Promise.all([
      a.client.from("github_installations").insert({
        organization_id: orgA,
        installation_id: 99,
        account_login: "victim",
      }),
      a.client.from("github_tracked_repos").update({ full_name: "x/y" }).eq("repo_id", 1),
      a.client.from("github_tracked_repos").delete().eq("repo_id", 1),
      a.client.rpc("set_github_tracked_repos", { p_organization_id: orgA, p_repos: [] }),
    ]);
    expect(denied.map((r) => r.error?.code)).toEqual(["42501", "42501", "42501", "42501"]);
    expect(await loadTrackedRepos(a.client, orgA)).toHaveLength(3);
  });

  it("cannot attach a repo to another organisation's installation", async () => {
    const { data } = await admin
      .from("github_installations")
      .select("id")
      .eq("organization_id", orgB)
      .single();
    const { error } = await admin.from("github_tracked_repos").insert({
      organization_id: orgA,
      github_installation_id: data!.id,
      repo_id: 50,
      full_name: "b/secret",
    });
    expect(error?.code).toBe("23503");
  });

  it("replaces the list, follows renames and drops unused installations", async () => {
    await saveTrackedRepos(admin, orgA, [repo(2, 10, "acme/renamed"), repo(4, 12)]);
    expect(await loadTrackedRepos(a.client, orgA)).toMatchObject([
      { repoId: 4, fullName: "acme/r4", installationId: 12 },
      { repoId: 2, fullName: "acme/renamed", installationId: 10 },
    ]);
    const { data } = await a.client.from("github_installations").select("installation_id");
    expect(data?.map((i) => i.installation_id).sort()).toEqual([10, 12]);
    expect(await loadTrackedRepos(b.client, orgB)).toHaveLength(1);
  });

  it("disconnects one organisation without touching the other", async () => {
    await saveTrackedRepos(admin, orgA, []);
    expect(await loadTrackedRepos(a.client, orgA)).toEqual([]);
    const { data } = await a.client.from("github_installations").select("id");
    expect(data).toEqual([]);
    expect(await loadTrackedRepos(b.client, orgB)).toHaveLength(1);
  });
});
