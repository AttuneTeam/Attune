import { getInstallationToken, graphql } from "./client";

export const WINDOW_DAYS = 30;
/** Per repo. A busier one is marked as truncated rather than read forever. */
const MAX_PAGES = 5;

export type TrackedRepo = { repoId: number; fullName: string; installationId: number };

export type GitHubEvent = {
  id: string;
  kind: "opened" | "merged" | "review" | "commit";
  /** Null when a commit's email is not linked to a GitHub account. */
  login: string | null;
  isBot: boolean;
  title: string;
  url: string;
  repo: string;
  at: string;
};

export type OpenPullRequest = {
  id: string;
  title: string;
  url: string;
  repo: string;
  login: string | null;
  createdAt: string;
  comments: number;
};

export type RepoActivity = {
  repo: string;
  events: GitHubEvent[];
  openPullRequests: OpenPullRequest[];
  /** There was more in the window than we read. */
  truncated: boolean;
};

type Actor = { login: string; __typename: string } | null;
type PageInfo = { hasNextPage: boolean; endCursor: string | null };
type PullRequestNode = {
  id: string;
  title: string;
  url: string;
  createdAt: string;
  mergedAt: string | null;
  updatedAt: string;
  author: Actor;
  reviews: { nodes: { id: string; submittedAt: string | null; url: string; author: Actor }[] };
};
type CommitNode = {
  oid: string;
  messageHeadline: string;
  url: string;
  committedDate: string;
  parents: { totalCount: number };
  author: { user: { login: string } | null } | null;
};
type RepoPage = {
  repository: {
    databaseId: number;
    nameWithOwner: string;
    pullRequests?: { pageInfo: PageInfo; nodes: PullRequestNode[] };
    openPullRequests?: {
      nodes: {
        id: string;
        title: string;
        url: string;
        createdAt: string;
        author: Actor;
        comments: { totalCount: number };
      }[];
    };
    defaultBranchRef?: {
      target: { history?: { pageInfo: PageInfo; nodes: CommitNode[] } } | null;
    } | null;
  } | null;
};

const QUERY = `
query RepoActivity(
  $owner: String!, $name: String!, $since: GitTimestamp!,
  $prCursor: String, $commitCursor: String,
  $first: Boolean!, $prs: Boolean!, $commits: Boolean!
) {
  repository(owner: $owner, name: $name) {
    databaseId
    nameWithOwner
    openPullRequests: pullRequests(
      first: 100, states: OPEN, orderBy: {field: CREATED_AT, direction: DESC}
    ) @include(if: $first) {
      nodes { id title url createdAt author { login __typename } comments { totalCount } }
    }
    pullRequests(
      first: 50, after: $prCursor, orderBy: {field: UPDATED_AT, direction: DESC}
    ) @include(if: $prs) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id title url createdAt mergedAt updatedAt
        author { login __typename }
        reviews(last: 50) { nodes { id submittedAt url author { login __typename } } }
      }
    }
    defaultBranchRef @include(if: $commits) {
      target {
        ... on Commit {
          history(first: 100, since: $since, after: $commitCursor) {
            pageInfo { hasNextPage endCursor }
            nodes {
              oid messageHeadline url committedDate
              parents { totalCount }
              author { user { login } }
            }
          }
        }
      }
    }
  }
}`;

export class RepoUnavailableError extends Error {
  name = "RepoUnavailableError";
}

export async function fetchRepoActivity(
  tracked: TrackedRepo,
  now = Date.now(),
): Promise<RepoActivity> {
  const since = new Date(now - WINDOW_DAYS * 86_400_000).toISOString();
  const [owner, name] = tracked.fullName.split("/");
  const token = await getInstallationToken(tracked.installationId);

  const pullRequests: PullRequestNode[] = [];
  const commits: CommitNode[] = [];
  const openPullRequests: OpenPullRequest[] = [];
  let repo = tracked.fullName;
  let prCursor: string | null = null;
  let commitCursor: string | null = null;
  let morePrs = true;
  let moreCommits = true;

  for (let page = 0; page < MAX_PAGES && (morePrs || moreCommits); page++) {
    const data: RepoPage = await graphql<RepoPage>(token, QUERY, {
      owner,
      name,
      since,
      prCursor,
      commitCursor,
      first: page === 0,
      prs: morePrs,
      commits: moreCommits,
    });
    const repository = data.repository;
    // After a rename the old name can be taken by a different repo, one nobody
    // here chose to follow.
    if (!repository || repository.databaseId !== tracked.repoId) {
      throw new RepoUnavailableError("The repo was moved, deleted or is no longer shared");
    }
    repo = repository.nameWithOwner;

    for (const pr of repository.openPullRequests?.nodes ?? []) {
      openPullRequests.push({
        id: pr.id,
        title: pr.title,
        url: pr.url,
        repo,
        login: pr.author?.login ?? null,
        createdAt: pr.createdAt,
        comments: pr.comments.totalCount,
      });
    }
    if (morePrs) {
      const list = repository.pullRequests;
      const nodes = list?.nodes ?? [];
      pullRequests.push(...nodes);
      prCursor = list?.pageInfo.endCursor ?? null;
      // Newest update first, so one stale PR means the rest are stale too.
      const reachedEnd = nodes.some((pr) => pr.updatedAt < since);
      morePrs = !!list?.pageInfo.hasNextPage && !reachedEnd;
    }
    if (moreCommits) {
      // An empty repo has no default branch.
      const history = repository.defaultBranchRef?.target?.history;
      commits.push(...(history?.nodes ?? []));
      commitCursor = history?.pageInfo.endCursor ?? null;
      moreCommits = !!history?.pageInfo.hasNextPage;
    }
  }

  return {
    repo,
    events: toEvents(repo, pullRequests, commits, since),
    openPullRequests,
    truncated: morePrs || moreCommits,
  };
}

function toEvents(
  repo: string,
  pullRequests: PullRequestNode[],
  commits: CommitNode[],
  since: string,
): GitHubEvent[] {
  const events: GitHubEvent[] = [];
  const by = (actor: Actor) => ({
    login: actor?.login ?? null,
    isBot: actor?.__typename === "Bot",
  });

  for (const pr of pullRequests) {
    const base = { title: pr.title, url: pr.url, repo };
    if (pr.createdAt >= since) {
      events.push({ ...base, id: `opened:${pr.id}`, kind: "opened", at: pr.createdAt, ...by(pr.author) });
    }
    if (pr.mergedAt && pr.mergedAt >= since) {
      events.push({ ...base, id: `merged:${pr.id}`, kind: "merged", at: pr.mergedAt, ...by(pr.author) });
    }
    // Several reviews of one PR by one person are one PR reviewed. Replying on
    // your own PR also counts as a review to GitHub, but not to anyone else.
    const latest = new Map<string, GitHubEvent>();
    for (const review of pr.reviews.nodes) {
      const login = review.author?.login;
      if (!login || login === pr.author?.login) continue;
      if (!review.submittedAt || review.submittedAt < since) continue;
      const previous = latest.get(login);
      if (previous && previous.at >= review.submittedAt) continue;
      latest.set(login, {
        ...base,
        id: `review:${pr.id}:${login}`,
        kind: "review",
        at: review.submittedAt,
        url: review.url,
        ...by(review.author),
      });
    }
    events.push(...latest.values());
  }

  for (const commit of commits) {
    // Merge commits repeat work already counted.
    if (commit.parents.totalCount > 1) continue;
    const login = commit.author?.user?.login ?? null;
    events.push({
      id: `commit:${commit.oid}`,
      kind: "commit",
      login,
      isBot: !!login?.endsWith("[bot]"),
      title: commit.messageHeadline,
      url: commit.url,
      repo,
      at: commit.committedDate,
    });
  }
  return events;
}
