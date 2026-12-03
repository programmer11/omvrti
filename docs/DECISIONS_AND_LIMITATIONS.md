# Omvrti MVP: Decisions & Known Limitations

This document records the scoping decisions made before building the MVP and
the limitations that follow from them. Everything here is deliberate. Each item
names the path to remove the limitation later.

_Last updated: 2026-12-02_

---

## 1. Scope: Phase 1 only

| Decision | Phase 1 (mobile app + shared backend) is the only phase being built now. |
|---|---|

**Limitations**
- No Microsoft Teams personal tab/bot and no Glean custom action are built.
- Phase 2 is still accounted for in the architecture. All business logic sits in
  the API (`apps/api`), and all types, validation schemas, the signal catalog and
  the typed API client sit in `packages/shared`. A Teams tab or a Glean OpenAPI
  action can be added later as a thin presentation layer without changing the backend.

---

## 2. Database: local PostgreSQL

| Decision | Use local PostgreSQL (Postgres.app on the dev machine; `docker-compose.yml` is provided as an alternative). |
|---|---|

**Limitations**
- No hosted database is used. Running the demo on another machine needs Postgres there,
  or a `DATABASE_URL` pointing at Supabase/Neon. The schema is plain SQL, so it is portable.
- Backups, high availability and connection pooling (PgBouncer) are not configured.
- `pgvector` / AI search is not enabled (future work mentioned in the design doc).

---

## 3. Integrations: real connectors + built-in simulator

| Decision | Real OAuth/webhook connectors are implemented and turn on automatically once provider credentials are in `.env`. Until then, every signal can be connected in **demo mode**, and a simulator pushes realistic sample payloads through the exact same ingestion pipeline. |
|---|---|

**Limitations**
- **No credentials are configured yet.** Until Slack, Microsoft (Azure AD app) and
  Google OAuth client credentials are added, captured data for those signals is
  simulated, not real.
- **Webhooks need a public HTTPS URL** (e.g. ngrok) set as `PUBLIC_URL`. Without one,
  Slack, Microsoft Graph and Google cannot push events to a laptop.
- **Microsoft Teams chat messages** (`/me/chats/getAllMessages`) is a protected Graph API.
  It may need tenant admin consent, and its subscriptions expire after about 60 minutes. The API renews
  subscriptions automatically while it is running.
- **Apple Mail** uses IMAP IDLE with an Apple app-specific password. It works only while
  the API process is running. If the API is down, mail arriving in that window is not
  captured on restart (only new mail is watched).
- **Siri / Android voice** are captured through a per-user *capture token* and an HTTP
  call from an iOS Shortcut or Android automation (e.g. "HTTP Shortcuts" / Tasker).
  Native iOS App Intents and Android App Actions need a custom native build
  (`expo prebuild`) and are not part of this MVP.
- Apple restricts background access to Mail/Siri data, so there is no silent
  capture of system voice logs or call history. Capture is always user-initiated.
- The ingestion queue is **in-process**, with retries and idempotent inserts. Jobs that are
  in flight are lost if the API crashes. The upgrade path is to swap `InMemoryQueue` for
  BullMQ + Redis behind the same `JobQueue` interface.

---

## 4. Authentication: built-in email/password

| Decision | Authentication is built in: email + password (bcrypt hashes) and signed JWTs issued by the API. There is no third-party auth provider. |
|---|---|

**Limitations**
- No SSO (Microsoft/Google login), no password reset, no email verification, no MFA.
- JWTs are long-lived (7 days by default) with no refresh-token rotation or server-side revocation.
- Third-party OAuth tokens are encrypted at rest with AES-256-GCM using a single
  `ENCRYPTION_KEY` from `.env`. There is no KMS and no key rotation.
- Auth is isolated in `apps/api/src/auth/`, so swapping in Clerk/Auth0 later changes one
  module plus the login screen.
- Connecting an OAuth signal ends on an API-hosted **confirmation page** ("Link account X to Omvrti
  account Y?"). This guards against OAuth login CSRF, at the cost of one extra click. Pending links
  are held in memory for 10 minutes, so an API restart mid-flow means clicking Connect again.
- The design targets **up to 100 users**. Basic login rate limiting is included, but
  no load testing has been done.

---

## 5. Mobile testing target: Expo web (browser)

| Decision | The mobile app (Expo / React Native) is developed and tested mainly in a **web browser** using Expo web. |
|---|---|

**Limitations**
- iOS/Android native builds are **not verified**. The code avoids web-only APIs and
  should run in Expo Go, but this has not been tested on devices or simulators.
- On web, OAuth "Connect" opens the provider in a new browser tab. On native it would
  use the system browser and return via deep link. Deep-link return is not wired up,
  so the user switches back to the app by hand, and the app picks up the new status by polling.
- The real-time feed uses **polling** (every ~4s), not push/WebSockets. This is good
  enough for "near real time" at 100 users.
- Push notifications are not implemented.
