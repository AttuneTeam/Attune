import { fetchRepoActivity } from "./activity";

const mocks = vi.hoisted(() => ({ graphql: vi.fn() }));
vi.mock("./client", () => ({
  graphql: mocks.graphql,
  getInstallationToken: async () => "token",
}));

const NOW = Date.parse("2026-12-24T12:00:00Z");
const tracked = { repoId: 1, fullName: "acme/api", installationId: 9 };
const user = (login: string, type = "User") => ({ login, __typename: type });
const done = { hasNextPage: false, endCursor: null };
const more = { hasNextPage: true, endCursor: "next" };

const pr = (overrides: object = {}) => ({
  id: "PR1",
  title: "Add billing",
  url: "https://github.com/acme/api/pull/1",
  createdAt: "2026-12-20T00:00:00Z",
  mergedAt: null,
  updatedAt: "2026-12-21T00:00:00Z",
  author: user("ana"),
  reviews: { nodes: [] },
  ...overrides,
});
const review = (login: string, submittedAt: string | null, id = `${login}${submittedAt}`) => ({
  id,
  submittedAt,
  url: `https://github.com/review/${id}`,
  author: user(login),
});
const commit = (oid: string, login: string | null, parents = 1) => ({
  oid,
  messageHeadline: `Commit ${oid}`,
  url: `https://github.com/c/${oid}`,
  committedDate: "2026-12-22T00:00:00Z",
  parents: { totalCount: parents },
  author: { user: login ? { login } : null },
});
const page = (overrides: object = {}) => ({
  repository: {
    databaseId: 1,
    nameWithOwner: "acme/api",
    openPullRequests: { nodes: [] },
    pullRequests: { pageInfo: done, nodes: [] },
    defaultBranchRef: { target: { history: { pageInfo: done, nodes: [] } } },
    ...overrides,
  },
});
const prs = (nodes: object[], pageInfo: object = done) => ({ pullRequests: { pageInfo, nodes } });
const history = (nodes: object[], pageInfo: object = done) => ({
  defaultBranchRef: { target: { history: { pageInfo, nodes } } },
});
const ids = async () => (await fetchRepoActivity(tracked, NOW)).events.map((e) => e.id);

describe("fetchRepoActivity", () => {
  beforeEach(() => mocks.graphql.mockReset());

  it("counts opening and merging separately, each only if it was in the window", async () => {
    mocks.graphql.mockResolvedValue(
      page(prs([pr({ createdAt: "2026-10-01T00:00:00Z", mergedAt: "2026-12-21T00:00:00Z" })])),
    );
    expect(await ids()).toEqual(["merged:PR1"]);
  });

  it("counts one review per person per PR, not their own or unsent ones", async () => {
    mocks.graphql.mockResolvedValue(
      page(
        prs([
          pr({
            reviews: {
              nodes: [
                review("bo", "2026-12-21T00:00:00Z"),
                review("bo", "2026-12-22T00:00:00Z"),
                review("ana", "2026-12-22T00:00:00Z"),
                review("cy", null),
                review("di", "2026-10-01T00:00:00Z"),
              ],
            },
          }),
        ]),
      ),
    );
    const { events } = await fetchRepoActivity(tracked, NOW);
    const reviews = events.filter((e) => e.kind === "review");
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ login: "bo", at: "2026-12-22T00:00:00Z" });
  });

  it("skips merge commits and keeps commits with no GitHub account", async () => {
    mocks.graphql.mockResolvedValue(
      page(history([commit("a", "ana"), commit("b", "ana", 2), commit("c", null)])),
    );
    expect(await ids()).toEqual(["commit:a", "commit:c"]);
  });

  it("follows pages, and stops at the first PR older than the window", async () => {
    mocks.graphql
      .mockResolvedValueOnce(page({ ...prs([pr()], more), ...history([commit("a", "ana")]) }))
      .mockResolvedValueOnce(
        page(prs([pr({ id: "OLD", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z" })], more)),
      );
    const result = await fetchRepoActivity(tracked, NOW);
    expect(mocks.graphql).toHaveBeenCalledTimes(2);
    expect(mocks.graphql.mock.calls[1][2]).toMatchObject({
      prCursor: "next",
      first: false,
      prs: true,
      commits: false,
    });
    expect(result.truncated).toBe(false);
    expect(result.events).toHaveLength(2);
  });

  it("says so when a repo is too busy to read completely", async () => {
    mocks.graphql.mockResolvedValue(page(history([commit("a", "ana")], more)));
    const result = await fetchRepoActivity(tracked, NOW);
    expect(result.truncated).toBe(true);
    expect(mocks.graphql).toHaveBeenCalledTimes(5);
  });

  it("copes with an empty repo", async () => {
    mocks.graphql.mockResolvedValue(page({ defaultBranchRef: null }));
    expect(await ids()).toEqual([]);
  });

  it("refuses a different repo that has taken over the name", async () => {
    mocks.graphql.mockResolvedValue(page({ databaseId: 2, ...prs([pr()]) }));
    await expect(fetchRepoActivity(tracked, NOW)).rejects.toThrow("moved, deleted");
  });
});
