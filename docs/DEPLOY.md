# Deploying Omvrti

How to host the web app and API on the internet, so people can use Omvrti without your laptop and
providers can reach it without ngrok.

## What gets hosted

| Part | What it is | Where it can run |
|---|---|---|
| **Web app** | Static files from `npm run build:web` (Expo web export) | Any static host: Render static site, Vercel, Netlify, Cloudflare Pages |
| **API** | One long-running Node process (Docker image from the [`Dockerfile`](../Dockerfile)) | Render, Railway, Fly.io, or any server with Docker |
| **Database** | PostgreSQL 14 or newer | Render Postgres, Neon, Supabase, Railway |

**The API needs an always-on server; serverless hosting won't work.** The API keeps open
connections to users' mailboxes (IMAP IDLE) and runs its job queue in memory. Serverless platforms
such as Vercel/Netlify Functions or AWS Lambda stop the process between requests, which breaks
both.

**Run one API instance only.** The queue is in-process, so a second instance would run its own
queue and its own mail watchers. See [DECISIONS_AND_LIMITATIONS.md](DECISIONS_AND_LIMITATIONS.md).

**Approximate cost:** about $7–25/month (an always-on API plus a small paid database). Free tiers
work for a short demo, but the free API sleeps when idle and Render's free database is deleted after
30 days.

---

## Option A: Render (one Blueprint, recommended)

[`render.yaml`](../render.yaml) creates three things: the API (Docker, Starter plan), Postgres, and
the web app as a static site.

1. Push the repo to GitHub. Render can read private repos once you connect your GitHub account.
2. In the Render dashboard, choose **New → Blueprint**, then pick the repo.
3. Render asks for the values marked `sync: false`. Fill them in:
   - `PUBLIC_URL`: `https://omvrti-api.onrender.com`
   - `APP_URL`: `https://omvrti-web.onrender.com`
   - `EXPO_PUBLIC_API_URL`: `https://omvrti-api.onrender.com`
   - **Provider keys:** leave them empty for now. Those signals then run in demo mode.
4. Click **Apply**. Render generates `JWT_SECRET` and `ENCRYPTION_KEY` and links `DATABASE_URL`
   automatically. The API creates its tables when it first starts.
5. **Check the URLs.** If Render gave a service a different address (the name was already taken),
   correct the three values above in each service's **Environment** tab. Then redeploy, and redeploy
   the web app too: `EXPO_PUBLIC_API_URL` is fixed when the web app is built.
6. Run the checks in [After deploying](#after-deploying).

## Option B: any Docker host, plus a static host for the web app

**API:**
```bash
docker build -t omvrti-api .
docker run -d -p 4000:4000 --env-file .env.production --restart unless-stopped omvrti-api
```
Put HTTPS in front of it. Railway and Fly.io do this automatically; on your own server, use a
reverse proxy such as Caddy. Set the variables from the [table below](#environment-variables).

**Web app:**
```bash
EXPO_PUBLIC_API_URL=https://api.yourdomain.com npm run build:web
# upload apps/mobile/dist/ to Vercel, Netlify or Cloudflare Pages
```
On Vercel or Netlify, use the build command `npm ci && npm run build:web` and the output folder
`apps/mobile/dist`, and set `EXPO_PUBLIC_API_URL` in the project settings.

**Database:** create a Postgres database and set `DATABASE_URL`. For hosted databases that require
SSL, such as Neon, keep `?sslmode=require` at the end of the connection string.

---

## Environment variables

| Variable | Production value | Notes |
|---|---|---|
| `NODE_ENV` | `production` | Set in the Dockerfile. In production the API **refuses to start** without real `JWT_SECRET` and `ENCRYPTION_KEY`. |
| `DATABASE_URL` | the host's connection string | Logs mask the password. |
| `JWT_SECRET` | long random string | Changing it signs everyone out. |
| `ENCRYPTION_KEY` | 32 random bytes, base64 | Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. **Keep it safe:** changing or losing it makes stored connections unreadable, and users must reconnect. |
| `PUBLIC_URL` | `https://<api host>` | Used for OAuth return addresses, webhooks and the Siri setup instructions. |
| `APP_URL` | `https://<web app host>` | The "Back to Omvrti" link after OAuth. |
| `LOG_LEVEL` | `info` | Set in the Dockerfile. `debug` logs every pipeline step. |
| `DEBUG_ROUTES` | leave unset | `/debug` is **off** in production. Keep it off: it shows message summaries and has no login. |
| `PORT` | leave unset | Defaults to 4000. Most hosts read the port from the Dockerfile's `EXPOSE`, or set `PORT` themselves. |
| Provider keys | optional | See below. Without them, those signals run in demo mode. |

## Connecting real providers

Each provider needs its return address (redirect URI) or webhook pointed at the hosted API:

| Provider | Where | What to set |
|---|---|---|
| **Google Calendar** | Google Cloud Console → Credentials → your OAuth client | Authorized redirect URI: `https://<api host>/oauth/google/callback`. While the app is in *Testing* mode, add each user's Google account under *Test users*. Everyone else sees "Access blocked". To open it to anyone, submit the app for Google verification; the calendar scope is classed as sensitive. |
| **Microsoft** (Teams, Outlook) | Azure Portal → App registrations | Redirect URI: `https://<api host>/oauth/microsoft/callback`. |
| **Slack** | api.slack.com/apps → your app | OAuth redirect URL: `https://<api host>/oauth/slack/callback`. Event Subscriptions request URL: `https://<api host>/webhooks/slack`. |
| **Siri** | The iPhone Shortcut | Reconnect Siri in the hosted app, open **Setup** and use the new address and capture token it shows. Old local tokens don't carry over. |
| **Apple Mail / Gmail** | Nothing on the server | Users enter their email and app password in the app. |

Then add the client IDs and secrets as environment variables and redeploy. `npm run doctor`
(run locally against the same `.env`) shows which providers are configured.

## After deploying

1. `https://<api host>/health` returns `{"ok":true,"db":"ok",...}`.
2. `https://<api host>/debug` returns **404**, which means debug routes are off.
3. Open the web app, create an account (don't run `db:seed` in production; see below), connect a
   signal in demo mode, send a test event, and watch it appear in the Feed.
4. The Debug tab in the app shows the hosted API URL, and health is green.
5. Connect Siri, run the curl command from **Setup**, and check that the note appears.

## Before sharing the link

From [PRIVACY_TODO.md](PRIVACY_TODO.md):

- **Don't seed demo data.** `npm run db:seed` creates `demo@omvrti.dev` with the password
  `password123`, which is printed in the README.
- **Restrict the IMAP server.** The Apple Mail connect request accepts any `host`, so a caller could
  point the API at their own server. Allow only known mail servers before opening sign-ups.
- **Data deletion and trace retention.** Disconnecting keeps captured items, and the trace keeps
  summaries indefinitely. Fix both or tell users.
- **Backups.** Turn on your database host's backups, and store `ENCRYPTION_KEY` somewhere outside
  the host as well.

## What CI checks

Every push and pull request runs `.github/workflows/ci.yml`:
- typecheck, tests and the web build;
- a **Docker job** that builds this image, starts it in production mode against Postgres, and waits
  for `/health`.

A broken Dockerfile fails CI before it reaches a host.
