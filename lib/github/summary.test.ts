import type { GitHubEvent } from "./activity";
import { normaliseHandle, personActivity, summarise, type RepoResult } from "./summary";

const now = Date.parse("2026-12-24T12:00:00Z");
let next = 0;
const event = (
  kind: GitHubEvent["kind"],
  login: string | null,
  overrides: Partial<GitHubEvent> = {},
): GitHubEvent => ({
  id: `e${next++}`,
  kind,
  login,
  isBot: false,
  title: "Something",
  url: "https://github.com/x",
  repo: "acme/api",
  at: "2026-12-23T00:00:00Z",
  ...overrides,
});
const repo = (fullName: string, events: GitHubEvent[], truncated = false): RepoResult => ({
  fullName,
  activity: {
    repo: fullName,
    truncated,
    events: events.map((e) => ({ ...e, repo: fullName })),
    openPullRequests: [],
  },
});
const people = [
  { id: "2", name: "Zoe", handle: "@Zoe-Dev" },
  { id: "1", name: "Ana", handle: "https://github.com/ana" },
];

describe("summarise", () => {
  const results = [
    repo("acme/web", [event("merged", "ana"), event("commit", "stranger")]),
    repo("acme/api", [
      event("opened", "ANA"),
      event("review", "zoe-dev", { at: "2026-12-24T00:00:00Z" }),
      event("commit", "zoe-dev", { at: "2026-12-01T00:00:00Z" }),
      event("commit", "dependabot", { isBot: true }),
      event("commit", null),
    ]),
  ];

  it("adds up repos for the people it knows, alphabetically", () => {
    const summary = summarise(results, people, { days: 7, now });
    expect(summary.totals).toEqual({ opened: 1, merged: 1, reviews: 1, commits: 0 });
    expect(summary.people.map((p) => [p.name, p.counts])).toEqual([
      ["Ana", { opened: 1, merged: 1, reviews: 0, commits: 0 }],
      ["Zoe", { opened: 0, merged: 0, reviews: 1, commits: 0 }],
    ]);
    expect(summary.repos.map((r) => r.repo)).toEqual(["acme/api", "acme/web"]);
    expect(summary.feed[0]).toMatchObject({ kind: "review", person: { name: "Zoe" } });
  });

  it("widens to 30 days", () => {
    expect(summarise(results, people, { days: 30, now }).totals.commits).toBe(1);
  });

  it("reports unlinked people, but not bots", () => {
    const { unlinked } = summarise(results, people, { days: 7, now });
    expect(unlinked).toEqual([{ login: "stranger", events: 1 }]);
  });

  it("filters the totals and feed while leaving each list whole", () => {
    const summary = summarise(results, people, { days: 7, now, personId: "1", repo: "acme/web" });
    expect(summary.totals).toEqual({ opened: 0, merged: 1, reviews: 0, commits: 0 });
    expect(summary.feed).toHaveLength(1);
    expect(summary.people).toHaveLength(2);
    expect(summary.repos.find((r) => r.repo === "acme/api")?.counts.opened).toBe(1);
  });

  it("names repos that failed or were cut short instead of showing zeros", () => {
    const summary = summarise(
      [{ fullName: "acme/gone", activity: null }, repo("acme/huge", [], true)],
      people,
      { days: 7, now },
    );
    expect(summary.unavailable).toEqual(["acme/gone"]);
    expect(summary.repos.map((r) => r.repo)).toEqual(["acme/huge"]);
    expect(summary.truncated).toEqual(["acme/huge"]);
  });

  it("gives one person's view for their tile and the assistants", () => {
    const zoe = personActivity(results, "@zoe-dev", now);
    expect(zoe.reviewsLast7Days).toBe(1);
    expect(zoe.lastCommit?.at).toBe("2026-12-01T00:00:00Z");
    expect(zoe.events.map((e) => e.kind)).toEqual(["review", "commit"]);
  });

  it.each(["octocat", "@Octocat", " https://github.com/octocat/ ", "github.com/octocat?x".slice(0, 18)])(
    "reads %j as octocat",
    (handle) => expect(normaliseHandle(handle)).toBe("octocat"),
  );
});
