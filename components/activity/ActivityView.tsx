import Link from "next/link";
import { formatDistanceToNow, parseISO } from "date-fns";
import { GitCommitHorizontal, GitMerge, GitPullRequest, MessageSquare } from "lucide-react";
import type { ActivitySummary, Counts } from "@/lib/github/summary";
import { cn } from "@/lib/utils";
import { LinkGitHubUser } from "./LinkGitHubUser";

const FEED_LIMIT = 50;
const UNLINKED_LIMIT = 10;

const METRICS: { key: keyof Counts; label: string }[] = [
  { key: "opened", label: "PRs opened" },
  { key: "merged", label: "PRs merged" },
  { key: "reviews", label: "PRs reviewed" },
  { key: "commits", label: "Commits" },
];

const KINDS = {
  opened: { icon: GitPullRequest, verb: "opened" },
  merged: { icon: GitMerge, verb: "merged" },
  review: { icon: MessageSquare, verb: "reviewed" },
  commit: { icon: GitCommitHorizontal, verb: "committed" },
};

export type ActivityFilters = { days: 7 | 30; person: string | null; repo: string | null };

function hrefFor(filters: ActivityFilters) {
  const params = new URLSearchParams();
  if (filters.days !== 7) params.set("days", String(filters.days));
  if (filters.person) params.set("person", filters.person);
  if (filters.repo) params.set("repo", filters.repo);
  const query = params.toString();
  return query ? `/activity?${query}` : "/activity";
}

export function ActivityView({
  summary,
  filters,
  managerId,
  linkableMembers,
}: {
  summary: ActivitySummary;
  filters: ActivityFilters;
  managerId: string;
  linkableMembers: { id: string; name: string }[];
}) {
  const person = summary.people.find((p) => p.id === filters.person);
  const shown = summary.feed.slice(0, FEED_LIMIT);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <nav aria-label="Period" className="flex rounded-lg bg-accent p-1">
          {([7, 30] as const).map((days) => (
            <Link
              key={days}
              href={hrefFor({ ...filters, days })}
              aria-current={filters.days === days ? "true" : undefined}
              className={cn(
                "rounded-md px-3 py-1",
                filters.days === days ? "bg-background font-medium" : "text-muted-foreground",
              )}
            >
              {days} days
            </Link>
          ))}
        </nav>
        {person && (
          <ClearFilter label={person.name} href={hrefFor({ ...filters, person: null })} />
        )}
        {filters.repo && (
          <ClearFilter label={filters.repo} href={hrefFor({ ...filters, repo: null })} />
        )}
      </div>

      {summary.unavailable.length > 0 && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-4 py-3 text-sm">
          Not included, because GitHub couldn&apos;t load them:{" "}
          <strong>{summary.unavailable.join(", ")}</strong>. If this continues, check that Attune
          still has access to them.
        </p>
      )}
      {summary.truncated.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Very busy, so older activity is left out and counts may be low:{" "}
          {summary.truncated.join(", ")}.
        </p>
      )}

      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {METRICS.map(({ key, label }) => (
          <div key={key} className="rounded-lg border bg-card p-4">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums">{summary.totals[key]}</dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-6 lg:grid-cols-2">
        <Breakdown
          title="By person"
          empty="Nobody is linked to a GitHub user yet."
          rows={summary.people.map((p) => ({
            key: p.id,
            label: p.name,
            counts: p.counts,
            active: p.id === filters.person,
            href: hrefFor({ ...filters, person: p.id === filters.person ? null : p.id }),
          }))}
        />
        <Breakdown
          title="By repo"
          empty="No repos could be loaded."
          rows={summary.repos.map(({ repo, counts }) => ({
            key: repo,
            label: repo,
            counts,
            active: repo === filters.repo,
            href: hrefFor({ ...filters, repo: repo === filters.repo ? null : repo }),
          }))}
        />
      </div>

      {summary.unlinked.length > 0 && (
        <section className="rounded-lg border bg-card p-4">
          <h2 className="text-sm font-semibold">Not linked to anyone</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            These GitHub users were active in your repos but aren&apos;t counted above.
          </p>
          <ul className="mt-3 space-y-2">
            {summary.unlinked.slice(0, UNLINKED_LIMIT).map(({ login, events }) => (
              <li key={login} className="flex items-center gap-3 text-sm">
                <span className="min-w-0 truncate">@{login}</span>
                <span className="text-xs text-muted-foreground">
                  {events} event{events === 1 ? "" : "s"}
                </span>
                {linkableMembers.length > 0 && (
                  <span className="ml-auto">
                    <LinkGitHubUser login={login} managerId={managerId} members={linkableMembers} />
                  </span>
                )}
              </li>
            ))}
          </ul>
          {summary.unlinked.length > UNLINKED_LIMIT && (
            <p className="mt-2 text-xs text-muted-foreground">
              and {summary.unlinked.length - UNLINKED_LIMIT} more
            </p>
          )}
        </section>
      )}

      <section className="rounded-lg border bg-card p-4">
        <h2 className="text-sm font-semibold">Recent activity</h2>
        {shown.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">No activity in this period.</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {shown.map((item) => {
              const { icon: Icon, verb } = KINDS[item.kind];
              return (
                <li key={item.id} className="flex items-start gap-3 text-sm">
                  <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="line-clamp-1 font-medium underline-offset-2 hover:underline"
                    >
                      {item.title}
                    </a>
                    <p className="text-xs text-muted-foreground">
                      <Link href={`/team/${item.person.id}`} className="hover:text-foreground">
                        {item.person.name}
                      </Link>{" "}
                      {verb} · {item.repo} ·{" "}
                      {formatDistanceToNow(parseISO(item.at), { addSuffix: true })}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {summary.feed.length > FEED_LIMIT && (
          <p className="mt-3 text-xs text-muted-foreground">
            Showing the latest {FEED_LIMIT} of {summary.feed.length}.
          </p>
        )}
      </section>
    </div>
  );
}

function ClearFilter({ label, href }: { label: string; href: string }) {
  return (
    <Link href={href} className="rounded-full bg-accent px-3 py-1 text-xs hover:bg-muted">
      {label} <span aria-hidden>×</span>
      <span className="sr-only">, remove filter</span>
    </Link>
  );
}

function Breakdown({
  title,
  empty,
  rows,
}: {
  title: string;
  empty: string;
  rows: { key: string; label: string; counts: Counts; active: boolean; href: string }[];
}) {
  return (
    <section className="min-w-0 rounded-lg border bg-card p-4">
      <h2 className="text-sm font-semibold">{title}</h2>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">{empty}</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-xs sm:text-sm">
            <thead>
              <tr className="text-xs text-muted-foreground">
                <th scope="col" className="pb-2 text-left font-normal">
                  <span className="sr-only">Name</span>
                </th>
                {["Opened", "Merged", "Reviewed", "Commits"].map((label) => (
                  <th key={label} scope="col" className="pb-2 pl-2 text-right sm:pl-3 font-normal">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key} className={cn(row.active && "bg-accent")}>
                  <th scope="row" className="max-w-48 truncate py-1.5 text-left font-medium">
                    <Link
                      href={row.href}
                      aria-current={row.active ? "true" : undefined}
                      className="underline-offset-2 hover:underline"
                    >
                      {row.label}
                    </Link>
                  </th>
                  {METRICS.map(({ key }) => (
                    <td key={key} className="py-1.5 pl-2 text-right sm:pl-3 tabular-nums">
                      {row.counts[key]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
