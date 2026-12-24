# GitHub: connect, choose repos, see activity across them

**Intent.** A manager connects GitHub, ticks the repos their organisation follows, and sees
the team's activity across all of them on one page. Before this, each person had a single
"org or repo" text filter, read through one `GITHUB_TOKEN` shared by every customer.

## Decisions

- One repo list per organisation, not per person. Up to 30 repos.
- A separate `/activity` page, in the sidebar only once repos are followed.
- People are listed alphabetically. Commit and PR counts are not a performance ranking.

## Approaches

- **GitHub App, read-only (chosen).** Short-lived tokens, nothing long-lived in our database.
  An OAuth app needs `repo`, which includes write. Pasted tokens expire and must be stored.
- **Fetch live, cached 15 minutes (chosen).** A sync job would allow history beyond 30 days,
  at the cost of a job, webhooks and stored activity.
- **Read each repo (chosen).** Search allows five OR operators and 30 requests a minute.

## How it works

- Connecting signs the user in to GitHub (`state` is random, sealed and single use). Their user
  token stays in an encrypted, http-only cookie for at most an hour and is never stored.
- The picker lists what *that user* can access through installations of the app, and saving
  checks against the same list. The `installation_id` GitHub puts in the return URL can be
  spoofed, so it is never read.
- `github_installations` and `github_tracked_repos` are readable by the organisation and
  writable only by the server. A repo can only reference an installation in its own organisation.
- Activity is read with an installation token, from followed repos only. A repo whose numeric id
  no longer matches (renamed and replaced) is reported as unavailable, not read.
- One failing repo is named on the page; the others still show.

## Not included

Alerts, AI summaries, trends beyond 30 days, GitLab, Bitbucket. `github_activity_snapshots` is
no longer written, and is left in place.
