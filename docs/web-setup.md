# Putting the web version online

The web version is the same app running in a browser. Boards live in a Supabase account per user instead of local
files; AI calls go straight from the browser to Anthropic with each user's own key. Everything below fits in free tiers.

| Piece | Service | Free tier (check current limits) |
| --- | --- | --- |
| Database, sign-in | Supabase | 500 MB database, 50k monthly users; pauses after ~a week with no activity |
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
4. **Authentication → Providers**
   - Email: on (magic links). Supabase's built-in email only sends a few per hour; for real use set up custom SMTP
     (e.g. Resend's free tier) under **Authentication → Emails → SMTP Settings**, or drop `email` from `VITE_AUTH_PROVIDERS`.
   - GitHub: create an OAuth app at https://github.com/settings/developers with callback URL
     `https://<project-ref>.supabase.co/auth/v1/callback`; paste its client id and secret into Supabase.
   - Google: create an OAuth client (Web application) in Google Cloud Console → APIs & Services → Credentials, with the
     same callback URL as an authorised redirect URI; paste its client id and secret into Supabase.
5. **Project Settings → API**: copy the Project URL and the anon / publishable key (safe to put in the website; the
   database rules decide what it can reach). Never use the `service_role` / secret key in the website.

## 2. Cloudflare Pages

1. https://dash.cloudflare.com → Workers & Pages → Create → Pages → Connect to Git → this repository.
2. Build settings: framework preset **None**, build command `npm run build`, output directory `dist`, production branch `main`.
3. Environment variables (Production and Preview):
   - `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (from step 1.5)
   - `VITE_AUTH_PROVIDERS` = `google,github,email` (only the ones you enabled)
   - `NODE_VERSION` = `22`
   - `ELECTRON_SKIP_BINARY_DOWNLOAD` = `1` (the website build doesn't need Electron's 100 MB download)
4. Deploy. Every push to `main` redeploys; other branches get preview URLs. If you use a preview URL to sign in, add it
   to Supabase's Redirect URLs too.

The build writes `dist/_headers` with a Content-Security-Policy that only allows connections to your Supabase project
and to Anthropic. If you change the Supabase project, redeploy.

## 3. Backups (optional but recommended)

Repository → Settings → Secrets and variables → Actions → New repository secret:

- `SUPABASE_DB_URL`: Supabase → **Connect** → *Session pooler* connection string, with your database password in it
- `BACKUP_PASSPHRASE`: a long random passphrase. Keep a copy elsewhere: backups can't be opened without it.
- `SUPABASE_URL`, `SUPABASE_ANON_KEY` (optional): lets the job also ping the project daily so it isn't paused.

Then Actions → *Backup database* → Run workflow once to check it. Backups are kept 14 days as encrypted artifacts.
Restore into a fresh project: `gpg -d backup-….sql.gz.gpg | gunzip | psql "<connection string>"`.

## Local development

    npm run web                 # browser-only mode: no .env, boards in localStorage, no sign-in

With a local Supabase (needs Docker):

    supabase start              # prints the local API URL and anon key
    cp .env.example .env        # put those two values in, VITE_AUTH_PROVIDERS=email
    npm run web                 # sign-in emails land in Mailpit: http://127.0.0.1:54324

## What the web version doesn't have

The Claude Code panel (terminal and chat) needs Claude Code installed on the computer, so it is desktop-only. The
assistant panel, Ctrl+K and every other AI action work in the browser with an API key.
