# CLAUDE.md: guide for AI coding agents

This file is read automatically by Claude Code (and is a good primer for Cursor/Copilot/humans).
Product context and architecture: [README.md](README.md). Scope and known limitations:
[docs/DECISIONS_AND_LIMITATIONS.md](docs/DECISIONS_AND_LIMITATIONS.md).

## What this is
Omvrti Phase 1: capture 8 productivity signals into one Postgres DB.
`apps/api` (Fastify + TS, run with tsx, no build) · `apps/mobile` (Expo, tested via web) ·
`packages/shared` (signal catalog, zod schemas, typed API client: imported as TS source).

## Commands (run from repo root)
```bash
npm run dev:api        # API :4000, auto-migrates, hot reload
npm run dev:mobile     # Expo web :8081
npm test               # vitest: normalizer unit tests + API tests on real Postgres (omvrti_test)
npm run typecheck      # tsc in all workspaces (must pass before you finish)
npm run doctor         # env / DB / provider / webhook diagnostics
npm run loadtest       # 100-user load test against the running API (docs/LOAD_TEST.md)
npm run build:web      # static web app → apps/mobile/dist (set EXPO_PUBLIC_API_URL)
npm run db:reset && npm run db:seed   # clean slate + demo@omvrti.dev / password123
```
Before saying a task is done: `npm run typecheck && npm test` must pass. For mobile changes also
run `cd apps/mobile && npx expo export --platform web --output-dir /tmp/omvrti-web` to prove it bundles.

## Rules (non-negotiable)
1. **Tenant isolation:** every query on user data filters by `user_id` from `req.user` (JWT) or
   from a connection row resolved by a verified token/subscription. Never trust a user id from the request body.
2. **SQL:** parameterized only (`$1, $2…` via `query()` in `db/pool.ts`). No string-built SQL with input.
   Table access goes through `db/connections.ts` or route-local queries; schema changes go in a
   **new** file `apps/api/src/db/migrations/NNN_name.sql` (never edit applied migrations).
3. **Secrets:** provider tokens/passwords are stored only via `encrypt()` (`lib/crypto.ts`) in
   `*_encrypted` columns, never in `metadata`, logs, API responses or traces. Logger redaction lives in `lib/logger.ts`.
4. **Webhooks:** verify before acting (Slack HMAC on raw body, Graph `clientState`, Google channel
   token). Rejections must call `trace({ stage: 'rejected' })`. Respond fast; heavy work goes through `enqueue()`.
5. **Config:** `process.env` is read **only** in `apps/api/src/config.ts` (zod-validated).
6. **Errors:** throw `AppError`/helpers from `lib/errors.ts`; validate input with `parse(schema, data)`.
   Never return ad-hoc error shapes; the client relies on `{ error: { code, message, requestId } }`.
7. **Contracts:** request/response types live in `packages/shared/src/schemas.ts`; change them there
   so API and app break together at compile time.

## How to add a new signal
1. Add it to `SIGNAL_TYPES` + `SIGNALS` in `packages/shared/src/signals.ts`.
2. New migration extending the `signal_type` CHECK constraint.
3. `apps/api/src/connectors/<name>.ts` implementing `Connector` (`normalize` must be **pure**;
   `sample()` must return fresh ids each call); register it in `connectors/index.ts` (TS enforces this).
4. Webhook route in `routes/webhooks.ts` if push-based; OAuth scopes in `lib/oauth.ts` if OAuth.
5. Tests: `test/normalizers.test.ts` covers it automatically; add edge cases.

## Debugging (use these before guessing)
- `http://localhost:4000/debug`: live ingestion trace; filter `?jobId=` / `?requestId=` / `?signalType=`.
- SQL: `SELECT * FROM ingestion_events ORDER BY id DESC LIMIT 50;`
- Every response has `x-request-id`; the same `reqId` appears in API logs. `LOG_LEVEL=trace` logs all SQL.
- Mobile Debug tab: API URL, health, last 50 requests with req ids.
- Trace stages: `received → queued → (resolved) → stored | duplicate | ignored`, failures: `retry`, `failed`, `rejected`.

## Gotchas
- `packages/shared` is `"type": "module"` with extensionless imports; it works under tsx and Metro. Don't add a build step.
- Postgres can't infer a type when one `$n` is used in two different contexts (error 42P08); pass a separate param.
- The ingestion queue is in-process: use `ingestQueue.drain()` in tests before asserting on the DB.
- Expo SDK is newer than most model training data: read `apps/mobile/AGENTS.md` and use `npx expo install`.
- The mobile app intentionally uses a simple tab switcher, not Expo Router.
- Deployment: `Dockerfile` (API) + `render.yaml`; see docs/DEPLOY.md. `tsx` is a runtime dependency
  (the API runs TS directly), so keep it in `dependencies`. Run one API instance only (in-process queue).

## Code review
Checklist: [docs/REVIEW_CHECKLIST.md](docs/REVIEW_CHECKLIST.md). PRs are reviewed by CI
(typecheck + tests) and the Claude PR review workflow (`.github/workflows/claude-review.yml`).
