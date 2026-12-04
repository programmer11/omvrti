# Omvrti: Phase 1 MVP

Omvrti captures information from **8 productivity signals** (Slack, Microsoft Teams, Outlook Mail,
Apple Mail, Siri, Android voice, Google Calendar, Outlook Calendar) in near real time and stores
it in **one PostgreSQL database**. Phase 1 is a mobile app (Expo / React Native, tested in the
browser) on top of a headless, API-first backend. Phase 2 (Teams tab, Glean action) is designed
for but not built. See [docs/DECISIONS_AND_LIMITATIONS.md](docs/DECISIONS_AND_LIMITATIONS.md).

## Documentation

| Deliverable | Document |
|---|---|
| Specification (original + requirement traceability) | [docs/SPECIFICATION.md](docs/SPECIFICATION.md) · [original PDF](docs/original/omvrti-Spec.pdf) |
| Design: architecture diagram, data flows, database design, stack choices | [docs/DESIGN.md](docs/DESIGN.md) · [original proposal PDF](docs/original/OmvrtiDesign.pdf) |
| Decisions and known limitations | [docs/DECISIONS_AND_LIMITATIONS.md](docs/DECISIONS_AND_LIMITATIONS.md) |
| Deploying: Render Blueprint, Docker, env vars, provider setup | [docs/DEPLOY.md](docs/DEPLOY.md) |
| Load test: 100-user target (passed at 100 and 200 users) | [docs/LOAD_TEST.md](docs/LOAD_TEST.md) |
| Privacy and data-leak to-dos | [docs/PRIVACY_TODO.md](docs/PRIVACY_TODO.md) |
| AI-native development + code review log | [docs/AI_DEVELOPMENT.md](docs/AI_DEVELOPMENT.md) · [docs/REVIEW_CHECKLIST.md](docs/REVIEW_CHECKLIST.md) · [CLAUDE.md](CLAUDE.md) |
| Demo video (2 min, narrated) and live demo script | [docs/demo/omvrti-demo.mp4](docs/demo/omvrti-demo.mp4) · [docs/DEMO.md](docs/DEMO.md) |

---

## Quick start (about 3 minutes)

Prerequisites: Node 20+, PostgreSQL running locally (Postgres.app, or `docker compose up -d`).

```bash
cd omvrti
cp .env.example .env            # defaults work for local dev
createdb omvrti                 # once (and `createdb omvrti_test` for tests)
npm install
npm run doctor                  # checks env, DB, providers, webhooks, and says how to fix problems
npm run loadtest                # 100-user load test against the running API → docs/LOAD_TEST.md
npm run db:seed                 # demo@omvrti.dev / password123 with 8 demo connections + 24 signals

# terminal 1: API on :4000 (auto-migrates, hot reloads)
npm run dev:api
# terminal 2: mobile app in the browser on :8081
npm run dev:mobile              # then press "w" if the browser doesn't open
```

Open the app, tap **Use seeded demo account → Log in**, then:
1. **Signal Hub** shows all 8 signals by category, each with a status badge.
2. Tap **Send test event** on any signal, then open **Feed**. The event appears within about 4s.
3. Open **http://localhost:4000/debug** to watch every pipeline step live.

Without provider credentials every signal connects in **demo mode**: a simulator feeds realistic
sample payloads through the *same* pipeline real webhooks use. Add credentials to `.env` and the
real connectors switch on (see [Connecting real providers](#connecting-real-providers)).

---

## Architecture and database (summary)

A **headless, API-first monorepo**. One Fastify API (`apps/api`) owns auth, the 8 connectors, the
ingestion pipeline and storage. The Expo app is a thin client over `packages/shared` (signal
catalog, zod contracts, typed API client), which a Phase 2 Teams tab or Glean action would reuse unchanged.
PostgreSQL holds four tables: `users`, `signal_connections` (encrypted tokens + status),
`captured_signals` (normalized text + raw JSONB, deduplicated) and `ingestion_events` (debug trace).

➡️ **Architecture diagram, data flows, full database design and technology choices: [docs/DESIGN.md](docs/DESIGN.md)**

## Repository layout

```
omvrti/
├── apps/
│   ├── api/                      Fastify API (Node + TypeScript, run with tsx, no build step)
│   │   ├── src/
│   │   │   ├── index.ts          boot: DB check → migrate → listen → IMAP watchers → scheduler
│   │   │   ├── app.ts            Fastify setup: request ids, error format, raw body, routes
│   │   │   ├── config.ts         the ONLY place env is read; validated with zod
│   │   │   ├── auth/             email/password + JWT (swap for Clerk/Auth0 here)
│   │   │   ├── connectors/       one file per provider; pure normalize() + sample()
│   │   │   ├── ingestion/        queue.ts (retries) + pipeline.ts (normalize → insert → trace)
│   │   │   ├── routes/           connections, signals, capture, webhooks, oauth, debug
│   │   │   ├── db/               pool, plain-SQL migrations, connections repository
│   │   │   ├── lib/              logger, errors, crypto (AES-256-GCM), oauth, trace
│   │   │   └── scripts/          migrate, seed, doctor
│   │   └── test/                 normalizer unit tests + full API tests (real Postgres)
│   └── mobile/                   Expo app: Auth, Signal Hub, Feed, Debug tabs
├── packages/shared/              signals.ts · schemas.ts · apiClient.ts
├── docs/DECISIONS_AND_LIMITATIONS.md
├── .env.example · docker-compose.yml · .vscode/launch.json
```

---

## How each signal is captured

| Signal | Mechanism | Real-time path |
|---|---|---|
| Slack | OAuth v2 (user scopes) + Events API | `POST /webhooks/slack` (HMAC verified) → queue |
| Teams messages | Microsoft OAuth + Graph subscription `/me/chats/getAllMessages` | `POST /webhooks/microsoft` → fetch resource → queue |
| Outlook Mail | Graph subscription on Inbox messages | same as above |
| Outlook Calendar | Graph subscription `/me/events` | same as above |
| Google Calendar | Google OAuth + `events.watch` + `syncToken` | `POST /webhooks/google` → incremental sync |
| Apple Mail | IMAP IDLE with app-specific password | long-lived IMAP connection per user |
| Siri | iOS Shortcut → `POST /v1/capture/siri` | capture token auth |
| Android | Assistant/HTTP-automation → `POST /v1/capture/android_voice` | capture token auth |

Graph and Google subscriptions are renewed automatically every 10 minutes (`src/scheduler.ts`).

---

## Debugging guide

The app is built so that most problems can be diagnosed without a debugger:

| Tool | Where | What it tells you |
|---|---|---|
| `npm run doctor` | terminal | env, DB, migrations, which providers are live, whether `PUBLIC_URL` is reachable, redirect URIs to register |
| **Debug dashboard** | http://localhost:4000/debug (localhost only unless `DEBUG_ROUTES=true`) | providers, queue stats + recent failures, every active connection with last error, live **ingestion trace** (click a job/request id to filter) |
| **Request ids** | every response | `x-request-id` header and `error.requestId` in every error body; same `reqId` in API logs and in `/debug?requestId=…` |
| **Structured errors** | every API error | `{ error: { code, message, requestId, details } }`; validation errors list each bad field; Postgres errors show `DATABASE_ERROR` + SQLSTATE in dev |
| **App Debug tab** | mobile app | API URL in use (editable at runtime), health check, token expiry, last 50 API calls with status/duration/req id |
| **Ingestion trace (SQL)** | psql | `SELECT * FROM ingestion_events ORDER BY id DESC LIMIT 50;` |
| **Log levels** | `.env` `LOG_LEVEL` | `debug` (default) logs every pipeline step; `trace` also logs every SQL query with params and timing |
| **Breakpoints** | VS Code | open the `omvrti` folder → Run and Debug → "API: debug (breakpoints)" or "API: debug tests" |
| **Simulator** | app or curl | `POST /v1/connections/:type/test-event` (as the user) or `POST /debug/simulate/:type {"email": "…"}` |
| **Tests** | `npm test` | normalizer unit tests for all 8 connectors + end-to-end API tests on a real DB |

### Common problems

| Symptom | Check |
|---|---|
| App says "Cannot reach API at …" | Is `npm run dev:api` running? On a phone, set the API URL in the Debug tab to your machine's LAN IP or ngrok URL. |
| Signal shows **Action needed** | The message under the badge is `last_error`; the same text is in `/debug` → Active connections. |
| Real webhook events don't arrive | `npm run doctor` → Webhooks. Providers need a public HTTPS `PUBLIC_URL`. Look for `rejected` rows in `/debug` (bad signing secret / clientState). |
| An event arrived but isn't in the feed | Filter `/debug` by the job id: `ignored` means `normalize()` skipped it (e.g. bot message), `duplicate` means it was already captured, `failed` shows the error. |
| `Failed to decrypt token` | `ENCRYPTION_KEY` changed after tokens were stored. Reconnect the signal. |
| Want a clean slate | `npm run db:reset && npm run db:seed` |

---

## Connecting real providers

1. Expose the API publicly: `ngrok http 4000`, then set `PUBLIC_URL=https://<id>.ngrok-free.app` in `.env`.
2. Run `npm run doctor` to print the exact redirect URIs to register.
3. **Slack**: create an app at api.slack.com/apps. Add user token scopes `channels:history groups:history im:history mpim:history`, redirect URL `{PUBLIC_URL}/oauth/slack/callback`. Under Event Subscriptions, set Request URL `{PUBLIC_URL}/webhooks/slack` and subscribe to *events on behalf of users* `message.channels message.groups message.im message.mpim`. Set `SLACK_CLIENT_ID/SECRET/SIGNING_SECRET`.
4. **Microsoft**: create an Azure App registration (multi-tenant + personal accounts, or your tenant). Add Web redirect URI `{PUBLIC_URL}/oauth/microsoft/callback`, delegated permissions `User.Read Mail.Read Calendars.Read Chat.Read offline_access`, and a client secret. Set `MICROSOFT_CLIENT_ID/SECRET` (`MICROSOFT_TENANT=common` by default).
5. **Google**: in Google Cloud Console, enable the Calendar API, configure the OAuth consent screen (add test users), and create a Web OAuth client with redirect `{PUBLIC_URL}/oauth/google/callback`. Set `GOOGLE_CLIENT_ID/SECRET`.
6. **Apple Mail**: no server setup. In the app, enter your iCloud email and an app-specific password (appleid.apple.com).
7. **Siri / Android**: tap Connect, then Setup, in the app. It shows the capture URL, token and a ready-to-run curl.

Restart the API after editing `.env`. Already-connected demo signals keep running in demo mode
until you Disconnect and Connect them again.

---

## API reference (v1)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/v1/auth/register` · `/v1/auth/login` | none | returns `{ token, user }` |
| GET | `/v1/auth/me` | JWT | current user |
| GET | `/v1/connections` | JWT | all 8 signals with status + which providers are live |
| POST | `/v1/connections/:type/connect` | JWT | `{ demo?, credentials? }` → `oauth` URL or `connected` |
| POST | `/v1/connections/:type/disconnect` | JWT | removes tokens + subscriptions |
| POST | `/v1/connections/:type/test-event` | JWT | simulator through the real pipeline |
| GET | `/v1/connections/:type/capture-token` | JWT | Siri/Android token + endpoint |
| GET | `/v1/signals?category&source&q&before&limit` | JWT | feed with cursor pagination |
| GET | `/v1/signals/stats` | JWT | counts per source |
| POST | `/v1/capture/:type` | capture token | voice note / call summary |
| POST | `/webhooks/slack` · `/webhooks/microsoft` · `/webhooks/google` | provider-verified | real-time ingestion |
| GET | `/oauth/:provider/callback` | signed state | OAuth completion page |
| GET | `/health` · `/debug` · `/debug/state` · `/debug/trace` | none (dev) | diagnostics |

---

## AI-native development

Full write-up, including every AI review finding and its fix: **[docs/AI_DEVELOPMENT.md](docs/AI_DEVELOPMENT.md)**.

- **Research and design:** Claude produced the architecture/stack proposal. Claude Code read the spec,
  asked the human the decisions it couldn't infer, and mapped the provider webhook/OAuth semantics.
- **Code generation:** Claude Code generated the monorepo, API, 8 connectors, tests and Expo app,
  verifying each step with `tsc`, `vitest`, a web bundle and live API calls.
- **AI-ready repo:** [`CLAUDE.md`](CLAUDE.md) gives any AI agent the commands, non-negotiable
  rules (tenant isolation, parameterized SQL, encrypted tokens, verified webhooks) and debugging tools.
- **Code review:** a `/code-review` pass found 10 issues, including a critical `.gitignore` problem and an OAuth CSRF.
  All applicable ones were fixed with regression tests. Every PR now gets **CI** (typecheck + tests on Postgres +
  web bundle) and a **Claude PR review** against [docs/REVIEW_CHECKLIST.md](docs/REVIEW_CHECKLIST.md)
  (add the `ANTHROPIC_API_KEY` repo secret to enable it).
