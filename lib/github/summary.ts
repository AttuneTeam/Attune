import type { GitHubEvent, OpenPullRequest, RepoActivity } from "./activity";

export type RepoResult =
  | { fullName: string; activity: RepoActivity }
  | { fullName: string; activity: null };

export type LinkedPerson = { id: string; name: string; handle: string };
export type Counts = { opened: number; merged: number; reviews: number; commits: number };
export type FeedItem = GitHubEvent & { person: { id: string; name: string } };

export type ActivitySummary = {
  totals: Counts;
  people: (LinkedPerson & { counts: Counts })[];
  repos: { repo: string; counts: Counts }[];
  feed: FeedItem[];
  /** GitHub users active here who are not linked to anyone, busiest first. */
  unlinked: { login: string; events: number }[];
  unavailable: string[];
  truncated: string[];
};

const COUNTER = {
  opened: "opened",
  merged: "merged",
  review: "reviews",
  commit: "commits",
} as const satisfies Record<GitHubEvent["kind"], keyof Counts>;

const noCounts = (): Counts => ({ opened: 0, merged: 0, reviews: 0, commits: 0 });

/** People type "@octocat" or paste a profile link; GitHub ignores case. */
export const normaliseHandle = (handle: string) =>
  handle
    .trim()
    .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "")
    .replace(/^@/, "")
    .replace(/\/.*$/, "")
    .toLowerCase();

export function summarise(
  results: RepoResult[],
  people: LinkedPerson[],
  options: { days: number; now?: number; personId?: string | null; repo?: string | null },
): ActivitySummary {
  const since = new Date((options.now ?? Date.now()) - options.days * 86_400_000).toISOString();
  const byHandle = new Map(people.map((p) => [normaliseHandle(p.handle), p]));
  const personCounts = new Map(people.map((p) => [p.id, noCounts()]));
  const repoCounts = new Map<string, Counts>();
  const unlinked = new Map<string, number>();
  const totals = noCounts();
  const feed: FeedItem[] = [];

  for (const { activity } of results) {
    if (!activity) continue;
    repoCounts.set(activity.repo, noCounts());
    for (const event of activity.events) {
      if (event.at < since) continue;
      const person = event.login ? byHandle.get(event.login.toLowerCase()) : undefined;
      if (!person) {
        if (event.login && !event.isBot) {
          unlinked.set(event.login, (unlinked.get(event.login) ?? 0) + 1);
        }
        continue;
      }
      const inPerson = !options.personId || options.personId === person.id;
      const inRepo = !options.repo || options.repo === activity.repo;
      const counter = COUNTER[event.kind];
      // Each breakdown ignores its own filter, so the other rows stay
      // comparable, and you can switch between them.
      if (inRepo) personCounts.get(person.id)![counter]++;
      if (inPerson) repoCounts.get(activity.repo)![counter]++;
      if (inPerson && inRepo) {
        totals[counter]++;
        feed.push({ ...event, person: { id: person.id, name: person.name } });
      }
    }
  }

  return {
    totals,
    people: people
      .map((p) => ({ ...p, counts: personCounts.get(p.id)! }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    repos: [...repoCounts]
      .map(([repo, counts]) => ({ repo, counts }))
      .sort((a, b) => a.repo.localeCompare(b.repo)),
    feed: feed.sort((a, b) => b.at.localeCompare(a.at)),
    unlinked: [...unlinked]
      .map(([login, events]) => ({ login, events }))
      .sort((a, b) => b.events - a.events || a.login.localeCompare(b.login)),
    unavailable: results.filter((r) => !r.activity).map((r) => r.fullName),
    truncated: results.flatMap((r) => (r.activity?.truncated ? [r.activity.repo] : [])),
  };
}

export type PersonActivity = {
  events: GitHubEvent[];
  openPullRequests: OpenPullRequest[];
  lastCommit: GitHubEvent | null;
  reviewsLast7Days: number;
  unavailable: string[];
};

export function personActivity(
  results: RepoResult[],
  handle: string,
  now = Date.now(),
): PersonActivity {
  const login = normaliseHandle(handle);
  const weekAgo = new Date(now - 7 * 86_400_000).toISOString();
  const theirs = (item: { login: string | null }) => item.login?.toLowerCase() === login;
  const events = results
    .flatMap((r) => r.activity?.events ?? [])
    .filter(theirs)
    .sort((a, b) => b.at.localeCompare(a.at));
  return {
    events,
    openPullRequests: results
      .flatMap((r) => r.activity?.openPullRequests ?? [])
      .filter(theirs)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    lastCommit: events.find((e) => e.kind === "commit") ?? null,
    reviewsLast7Days: events.filter((e) => e.kind === "review" && e.at >= weekAgo).length,
    unavailable: results.filter((r) => !r.activity).map((r) => r.fullName),
  };
}
