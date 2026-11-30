# Putting Better Notes online

This sets up accounts, cloud boards that several people edit at once, and the web version. The desktop app and the
browser use the same accounts and boards. Boards live in a Supabase account; edits travel through a small live sync server; AI calls go straight from the browser to Anthropic with each user's own key. Everything below fits in free tiers.

| Piece | Service | Free tier (check current limits) |
| --- | --- | --- |
| Database, sign-in | Supabase | 500 MB database, 50k monthly users; pauses after ~a week with no activity |
| Live sync | Cloudflare Workers + Durable Objects (`sync/`) | 100k requests a day (20 incoming socket messages count as one), 5 GB; over the limit, sync pauses until 00:00 UTC and edits wait on each device |
| Website | Cloudflare Pages | unlimited bandwidth, commercial use allowed |
| AI | each user's own Anthropic key | costs the site nothing |
| Backups | GitHub Actions (`.github/workflows/backup.yml`) | free on public repos |

## 1. Supabase

1. Create a project at https://supabase.com (pick the region closest to your users; note the database password).
2. Create the tables. Either paste `supabase/migrations/*.sql` into **SQL Editor** and run it, or with the CLI:

       supabase login
       supabase link --project-ref <project-ref>
       supabase db push

3. **Authentication → URL Configuration**
   - Site URL: your site, e.g. `https://better-notes.pages.dev`
   - Redirect URLs: add `https://better-notes.pages.dev/**` (and `http://localhost:5173/**` for local testing)
     and `http://127.0.0.1:*/**`: the desktop app signs in through the browser, which comes back to a one-time address
     on the same computer
4. **Authentication → Providers**
   - Email: on (magic links). Supabase's built-in email only sends a few per hour; for real use set up custom SMTP
     (e.g. Resend's free tier) under **Authentication → Emails → SMTP Settings**, or drop `email` from `VITE_AUTH_PROVIDERS`.
     To also offer a code to type (handy when the email is read on another device), add `{{ .Token }}` to
     **Authentication → Emails → Magic link** (and *Confirm signup*), e.g. `<p>Or enter this code: {{ .Token }}</p>`.
   - GitHub: create an OAuth app at https://github.com/settings/developers with callback URL
     `https://<project-ref>.supabase.co/auth/v1/callback`; paste its client id and secret into Supabase.
   - Google: create an OAuth client (Web application) in Google Cloud Console → APIs & Services → Credentials, with the
     same callback URL as an authorised redirect URI; paste its client id and secret into Supabase.
5. **Project Settings → API**: copy the Project URL and the anon / publishable key (safe to put in the website; the
   database rules decide what it can reach). Never use the `service_role` / secret key in the website.

## 2. The live sync server

One Durable Object per board holds its live copy. It has no secret key: it asks Supabase, with each connecting person's
own token, what they may do.

1. In `sync/wrangler.jsonc`, put the Project URL and anon key from step 1.5 into `vars`.
2. Deploy (the first time, `wrangler login` opens the browser):

       npm ci
       cd sync
       npm ci
       npx wrangler login
       npx wrangler deploy

3. It prints its address, like `https://better-notes-sync.<your-name>.workers.dev`. That is `VITE_SYNC_URL`.

After changing anything in `sync/` or in `src/live/{doc,proto,text}.ts` (which it shares with the app), deploy it again.
When the board format changes (`DOC_VERSION` in `src/live/doc.ts`), deploy the server first; older apps then say they
need an update instead of damaging boards.

## 3. Cloudflare Pages

1. https://dash.cloudflare.com → Workers & Pages → Create → Pages → Connect to Git → this repository.
2. Build settings: framework preset **None**, build command `npm run build`, output directory `dist`, production branch `main`.
3. Environment variables (Production and Preview):
   - `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (from step 1.5)
   - `VITE_SYNC_URL` (from step 2)
   - `VITE_AUTH_PROVIDERS` = `google,github,email` (only the ones you enabled)
   - `NODE_VERSION` = `22`
   - `ELECTRON_SKIP_BINARY_DOWNLOAD` = `1` (the website build doesn't need Electron's 100 MB download)
4. Deploy. Every push to `main` redeploys; other branches get preview URLs. If you use a preview URL to sign in, add it
   to Supabase's Redirect URLs too.

The build writes `dist/_headers` with a Content-Security-Policy that only allows connections to your Supabase project,
the sync server and Anthropic. If you change one of them, redeploy.

## 4. The desktop app

The installers are built by GitHub Actions. Repository → Settings → Secrets and variables → Actions → **Variables** (they
are public values, not secrets): `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_SYNC_URL`, `VITE_SITE_URL` (the
website, e.g. `https://better-notes.pages.dev`; invite links and snapshots point there), `VITE_AUTH_PROVIDERS`. Without them the
installers have no sign-in and keep everything on the computer. For your own copy run from this folder, put the same
lines in `.env`.

## 5. Backups (optional but recommended)

Repository → Settings → Secrets and variables → Actions → New repository secret:

- `SUPABASE_DB_URL`: Supabase → **Connect** → *Session pooler* connection string, with your database password in it
- `BACKUP_PASSPHRASE`: a long random passphrase. Keep a copy elsewhere: backups can't be opened without it.
- `SUPABASE_URL`, `SUPABASE_ANON_KEY` (optional): lets the job also ping the project daily so it isn't paused.

Then Actions → *Backup database* → Run workflow once to check it. Backups are kept 14 days as encrypted artifacts.
Restore into a fresh project: `gpg -d backup-….sql.gz.gpg | gunzip | psql "<connection string>"` (a few "already exists"
and "default privileges" errors are normal). The database holds each board as it was a few seconds after the last edit;
the live copies in the sync server are not part of the backup, so a restored project needs a fresh sync server (change
its `name` in `sync/wrangler.jsonc` before deploying).

## Local development

    npm run web                 # browser-only mode: no .env, boards in localStorage, no sign-in

With a local Supabase (needs Docker):

    supabase start              # prints the local API URL and anon key
    cp .env.example .env        # put those two values in, VITE_AUTH_PROVIDERS=email
    echo SUPABASE_URL=http://127.0.0.1:54321 > sync/.dev.vars     # the same two values again
    echo SUPABASE_ANON_KEY=... >> sync/.dev.vars
    cd sync && npm ci && npx wrangler dev                        # live sync on http://localhost:8787 (VITE_SYNC_URL)
    npm run web                 # sign-in emails land in Mailpit: http://127.0.0.1:54324

Tests: `npm test`. The database and server tests need `BN_TEST_URL`, `BN_TEST_ANON`, `BN_TEST_SERVICE` and `BN_TEST_SYNC`
(a throw-away local Supabase and `wrangler dev`), and are skipped without them.

## What the web version doesn't have

The Claude Code panel (terminal and chat) needs Claude Code installed on the computer, so it is desktop-only (on
Windows PCs that block the installer, see *Windows with Smart App Control* in the README). The
assistant panel, Ctrl+K and every other AI action work in the browser with an API key.
