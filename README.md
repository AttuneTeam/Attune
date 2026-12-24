This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Testing

[Vitest](https://vitest.dev) is the test runner. There is no end-to-end framework —
UI flows are verified manually.

```bash
npm test          # run everything once
npm run test:watch # watch mode while developing
npm run test:rls   # tenant-isolation suite only
npm run check      # lint + type check + tests
```

### Test projects

| Project | What it covers |
|---|---|
| `node` | Pure logic in `lib/` and route handlers, colocated as `<name>.test.ts` |
| `rls` | Row-Level Security / tenant isolation, in `tests/rls/` |
| `jsdom` | Reserved for component tests (not yet enabled) |

### Running the RLS tests

The tenant-isolation suite runs against a **real local Supabase stack** — mocking the
database would test the mock rather than the policies. Start it first:

```bash
supabase start   # requires Docker
npm run test:rls
```

Without a local stack the RLS tests **skip** with a message rather than failing, so
`npm test` still works on a machine with no Docker.

These tests create two throwaway manager accounts, assert that neither can read or
modify the other's rows across every tenant-scoped table, and delete both afterwards.
They use the anon key with real user sessions — never the service-role key, which
bypasses RLS and would make every assertion pass vacuously.

### Conventions

- Colocate tests as `<name>.test.ts` beside their source (`tests/rls/` is the exception).
- **Never call a real third-party API.** Stub `fetch`; see `lib/github/client.test.ts`.
- Cover failure paths, not just success.

> **Note:** `npm run check` currently exits 1 on pre-existing ESLint errors unrelated to
> tests. Type checking and tests are clean.

## GitHub activity

An organisation owner connects GitHub on their account page and picks up to 30 repos. The
**Activity** page then shows the team's PRs, reviews and commits across all of them. People are
matched by the GitHub username in their Integrations form.

It needs a GitHub App. Register one under your GitHub organisation's Settings, Developer
settings, GitHub Apps:

- **Callback URL:** `<NEXT_PUBLIC_APP_URL>/api/integrations/github/callback`. Add one for each
  environment, or use a separate app for local development.
- **Request user authorization (OAuth) during installation:** on.
- **Webhook:** off.
- **Repository permissions:** Contents, Pull requests and Metadata, all **read-only**.
- **Where can this app be installed:** any account, if customers will use it.

Then generate a client secret and a private key, and set `GITHUB_APP_SLUG` (the last part of the
app's public URL), `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` and
`GITHUB_APP_PRIVATE_KEY` in `.env.local` and in Vercel. `SUPABASE_SERVICE_ROLE_KEY` is needed too.

No GitHub credentials are stored in the database. See
[the design](docs/superpowers/specs/2026-12-24-github-repos-design.md).

## Fathom 1:1 ingestion

Each user connects their own Fathom account from their account page. Fathom then sends
every recording they finish to a webhook address of their own. If the only other
attendee is one of their team members, Attune files it as an interaction, shows Fathom's
summary in a **From Fathom** section apart from the notes, imports the action items, and
runs the same analysis as the **Process** button. Anything else is stored as `unmatched` and not analysed.

Only Fathom's summary is sent to OpenAI, never the transcript. API keys, transcripts,
stored summaries and raw payloads are encrypted with `FATHOM_ENCRYPTION_KEY`. Only
the person who recorded a meeting can read its summary. The action items and Attune's own
analysis belong to the interaction, so other members of that organisation can read them.

The first version copied the summary into the interaction's notes. Any import moves those
summaries out again, whatever their date, unless the notes have been edited since
(`separated` in the counts).

### 1. Set up the server (once)

Set these in `.env.local`, and in Vercel for production. See `.env.example`.

- `FATHOM_ENCRYPTION_KEY`: generate it with `openssl rand -base64 32`, keep a copy, and
  use the same one everywhere that shares a database.
- `SUPABASE_SERVICE_ROLE_KEY`: webhooks arrive without a signed-in user.
- `NEXT_PUBLIC_APP_URL`: the public `https` address Fathom should send recordings to.
- `OPENAI_API_KEY`: analysis for every connected user runs on this account.

### 2. Connect Fathom (each user)

In Fathom, open User Settings, API Access and create an API key. In Attune, open your
account page, choose **Connect** next to Fathom, paste the key and check the email
matches your Fathom account and calendar invites. Attune registers the webhook for you.
Team members need the email they use on calendar invites.

To change the key or email, disconnect and connect again. Disconnecting removes the
webhook and the saved key, and keeps the 1:1s already imported.

### Testing locally

```bash
ngrok http 3000
```

Set `NEXT_PUBLIC_APP_URL` to the `https` address ngrok prints, run `npm run dev`, then
connect Fathom as above. Disconnect when you finish, or Fathom keeps sending to it.

### 3. Import past 1:1s

**Import last 30 days** on the account page covers recent ones. If there are many, some
may be left over; choose it again after ten minutes to continue. For longer periods, use
the script:

```bash
npm run fathom:backfill -- --user me@example.com --since 2026-01-01
npm run fathom:backfill -- --user me@example.com --since 2026-01-01 --member person@example.com
```

It prints which database it is writing to, taken from `.env.local`. To import into
production, put the production values in `.env.fathom-prod` and run the command below.
Do not call it `.env.production.local`: Next.js loads that name by itself, which would
point local builds at production.

```bash
npx tsx --env-file=.env.fathom-prod scripts/fathom-backfill.ts --user me@example.com --since 2026-01-01
```

Both are safe to repeat. They also pick up meetings whose processing failed, and
unmatched ones whose attendee has since been added. Recordings from the last day that
Fathom is still processing are left for the webhook (`notReady`). Every new 1:1 is
analysed, which uses OpenAI credit, so try a recent `--since` first.

### 4. Check it end to end

Record a two-minute call whose calendar invite has only you and one team member, and wait
for Fathom to finish processing it. The server logs should show
`Fathom meeting <id>: matched`, and the 1:1 should appear under Interactions.

> Fathom's "Send test payload" button reports success even when the endpoint returns an
> error. Check Attune's logs instead.

To pick up edits made in Fathom afterwards, set `FATHOM_REFRESH_ENABLED=true` and
`CRON_SECRET`. A nightly job then re-checks the last 7 days for every connected user.
Your notes are never changed.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
