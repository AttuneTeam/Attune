import Link from "next/link";
import { redirect } from "next/navigation";
import { ActivityView } from "@/components/activity/ActivityView";
import { getGitHubActor } from "@/lib/github/actor";
import { loadOrganizationActivity } from "@/lib/github/cached";
import { summarise } from "@/lib/github/summary";

type Params = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value) || null;

export default async function ActivityPage({ searchParams }: { searchParams: Promise<Params> }) {
  const [params, actor] = await Promise.all([searchParams, getGitHubActor()]);
  if (!actor) redirect("/login");
  const { supabase, organizationId, userId } = actor;

  const [results, { data: members }, { data: integrations }] = await Promise.all([
    loadOrganizationActivity(supabase, organizationId),
    supabase
      .from("team_members")
      .select("id, name")
      .eq("organization_id", organizationId)
      .order("name"),
    supabase
      .from("team_member_integrations")
      .select("member_id, handle")
      .eq("organization_id", organizationId)
      .eq("provider", "github"),
  ]);

  const handles = new Map(
    (integrations ?? []).map((i: { member_id: string; handle: string }) => [i.member_id, i.handle]),
  );
  const team: { id: string; name: string }[] = members ?? [];
  const people = team.flatMap((member) => {
    const handle = handles.get(member.id);
    return handle ? [{ ...member, handle }] : [];
  });

  const days = one(params.days) === "30" ? 30 : 7;
  // An unknown filter, say from an old bookmark, would show a page of zeros.
  const person = people.find((p) => p.id === one(params.person))?.id ?? null;
  const repo =
    results?.find((r) => r.activity?.repo === one(params.repo))?.activity?.repo ?? null;

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 pt-16 sm:p-8">
      <div>
        <h1 className="text-2xl font-bold">Activity</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {results
            ? `Your team's work across ${results.length} GitHub repo${results.length === 1 ? "" : "s"}. Updated every 15 minutes.`
            : "See your team's work across all your GitHub repos."}
        </p>
      </div>
      {results ? (
        <ActivityView
          summary={summarise(results, people, { days, personId: person, repo })}
          filters={{ days, person, repo }}
          managerId={userId}
          linkableMembers={team.filter((member) => !handles.has(member.id))}
        />
      ) : (
        <Link
          href="/account"
          className="inline-flex rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
        >
          Connect GitHub
        </Link>
      )}
    </div>
  );
}
