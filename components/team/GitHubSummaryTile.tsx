import Link from "next/link";
import { formatDistanceToNow, parseISO } from "date-fns";
import { ExternalLink, GitPullRequest, MessageSquare } from "lucide-react";
import { errorLabel } from "@/lib/errors";
import { loadOrganizationActivity } from "@/lib/github/cached";
import { normaliseHandle, personActivity, type RepoResult } from "@/lib/github/summary";
import { createClient } from "@/lib/supabase/server";

type Props = { handle: string; organizationId: string };

/** Reads from GitHub, so render it inside Suspense with the skeleton below. */
export async function GitHubSummaryTile({ handle, organizationId }: Props) {
  let results: RepoResult[] | null;
  try {
    results = await loadOrganizationActivity(await createClient(), organizationId);
  } catch (error) {
    console.error("GitHub tile failed:", errorLabel(error));
    return (
      <Frame handle={handle}>
        <p className="text-xs text-destructive">Could not load GitHub activity.</p>
      </Frame>
    );
  }
  if (!results) {
    return (
      <Frame handle={handle}>
        <p className="text-xs text-muted-foreground">
          <Link href="/account" className="underline underline-offset-2 hover:text-foreground">
            Connect GitHub
          </Link>{" "}
          and choose repos to see activity here.
        </p>
      </Frame>
    );
  }

  const { lastCommit, openPullRequests, reviewsLast7Days, unavailable } = personActivity(
    results,
    handle,
  );

  return (
    <Frame handle={handle}>
      <div className="space-y-3">
        <div className="space-y-0.5">
          <TileLabel>Last commit</TileLabel>
          {lastCommit ? (
            <>
              <p className="text-sm font-medium">
                {formatDistanceToNow(parseISO(lastCommit.at), { addSuffix: true })}
              </p>
              <p className="text-[10px] text-muted-foreground truncate">{lastCommit.repo}</p>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">None in the last 30 days</p>
          )}
        </div>

        <div className="space-y-1">
          <TileLabel>
            <GitPullRequest className="h-3 w-3" />
            Open PRs
            <span className="ml-1 inline-flex items-center justify-center rounded-full bg-muted px-1.5 py-0 text-[10px] font-semibold text-foreground min-w-[16px]">
              {openPullRequests.length}
            </span>
          </TileLabel>
          {openPullRequests.length === 0 ? (
            <p className="text-xs text-muted-foreground">None open</p>
          ) : (
            <ul className="space-y-1.5">
              {openPullRequests.slice(0, 4).map((pr) => (
                <li key={pr.id} className="min-w-0">
                  <a
                    href={pr.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-medium hover:underline underline-offset-2 line-clamp-1 leading-snug block"
                  >
                    {pr.title}
                  </a>
                  <div className="flex items-center gap-2 mt-0.5 text-[10px] text-muted-foreground">
                    <span className="truncate">{pr.repo}</span>
                    <span className="shrink-0">{formatDistanceToNow(parseISO(pr.createdAt))}</span>
                    {pr.comments > 0 && (
                      <span className="shrink-0 flex items-center gap-0.5">
                        <MessageSquare className="h-2.5 w-2.5" />
                        {pr.comments}
                      </span>
                    )}
                  </div>
                </li>
              ))}
              {openPullRequests.length > 4 && (
                <li className="text-[10px] text-muted-foreground">
                  +{openPullRequests.length - 4} more
                </li>
              )}
            </ul>
          )}
        </div>

        <div className="space-y-1">
          <TileLabel>PRs reviewed, last 7 days</TileLabel>
          <p className="text-sm font-medium">{reviewsLast7Days}</p>
        </div>

        {unavailable.length > 0 && (
          <p className="text-[10px] text-destructive">
            Could not load {unavailable.join(", ")}
          </p>
        )}
      </div>
    </Frame>
  );
}

export function GitHubSummaryTileSkeleton({ handle }: { handle: string }) {
  return (
    <Frame handle={handle}>
      <div className="space-y-2 animate-pulse" role="status" aria-label="Loading GitHub activity">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-8 bg-muted rounded" />
        ))}
      </div>
    </Frame>
  );
}

function TileLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide flex items-center gap-1">
      {children}
    </p>
  );
}

function Frame({ handle, children }: { handle: string; children: React.ReactNode }) {
  const login = normaliseHandle(handle);
  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="flex items-center gap-2 mb-3">
        <svg
          className="h-3.5 w-3.5 text-muted-foreground shrink-0"
          viewBox="0 0 24 24"
          fill="currentColor"
        >
          <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z" />
        </svg>
        <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
          GitHub
        </span>
        <a
          href={`https://github.com/${login}`}
          target="_blank"
          rel="noopener noreferrer"
          className="ml-auto text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors"
        >
          @{login}
          <ExternalLink className="h-3 w-3" />
        </a>
      </div>
      {children}
    </div>
  );
}
