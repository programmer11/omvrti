# Omvrti MVP: Design

Original design proposal: [original/OmvrtiDesign.pdf](original/OmvrtiDesign.pdf). This document
describes the design **as built**, and § 7 lists where it differs from that proposal.
Requirements: [SPECIFICATION.md](SPECIFICATION.md).

Contents: 1. Overview · 2. Architecture diagram · 3. Components · 4. Data flows ·
5. Database design · 6. Technology choices · 7. Differences from the original design ·
8. Phase 2 reuse · 9. Security

---

## 1. Overview

A **headless, API-first monorepo**. One backend (`apps/api`) owns all logic: auth, connectors,
ingestion and storage. UIs are thin clients built on a shared TypeScript package
(`packages/shared`). Phase 1 ships one UI, the Expo mobile app. Phase 2 UIs (Teams tab, Glean
action) would reuse the same API and contracts unchanged.

## 2. Architecture diagram

```mermaid
flowchart TB
  subgraph UI["Presentation layer"]
    M["Phase 1: Mobile app<br/>Expo / React Native (+ web)"]
    T["Phase 2: Teams tab (future)"]:::future
    G["Phase 2: Glean action (future)"]:::future
  end
  subgraph Shared["packages/shared"]
    S["Signal catalog · zod schemas · typed API client"]
  end
  subgraph API["apps/api: Fastify + TypeScript"]
    A["Auth (bcrypt + JWT) · REST /v1/*"]
    W["Webhooks: Slack HMAC · Graph clientState · Google channel token"]
    C["Connectors (8): OAuth · subscriptions · IMAP IDLE · capture tokens"]
    Q["In-process queue (retries, backoff)"]
    P["Pipeline: resolve → normalize → dedupe insert → trace"]
    R["Scheduler: renew webhook subscriptions"]
    D["/debug dashboard + simulator"]
  end
  DB[("PostgreSQL<br/>users · signal_connections ·<br/>captured_signals · ingestion_events")]
  EXT["Slack · Microsoft Graph · Google Calendar ·<br/>iCloud IMAP · iOS Shortcuts / Android"]

  M --> S --> A
  T -.-> S
  G -.-> A
  EXT -- "webhooks / IMAP IDLE / capture" --> W --> Q --> P --> DB
  C <--> EXT
  R --> C
  A --> DB
  D --> DB
  classDef future stroke-dasharray: 5 5,opacity:0.6
```

## 3. Components

| Component | Location | Responsibility |
|---|---|---|
| Shared contracts | `packages/shared/src/` | `signals.ts` (the 8 signals: category, provider, auth kind), `schemas.ts` (zod request/response contracts), `apiClient.ts` (typed fetch client with request log) |
| Config | `apps/api/src/config.ts` | The only reader of env vars; zod-validated; fails fast in production without secrets |
| Auth | `apps/api/src/auth/` | Register/login (bcrypt), JWT issue/verify, login throttling |
| Connectors | `apps/api/src/connectors/` | One module per provider implementing `Connector`: pure `normalize()`, `sample()` fixture, optional `resolve()`, `onConnected()`, `onDisconnected()`, `renew()` |
| Routes | `apps/api/src/routes/` | `connections` (connect/disconnect/test-event), `signals` (feed), `capture` (voice), `webhooks`, `oauth` (callback + confirmation), `debug` |
| Ingestion | `apps/api/src/ingestion/` | `queue.ts` (concurrency, retries, backoff), `pipeline.ts` (resolve → normalize → insert → trace) |
| Scheduler | `apps/api/src/scheduler.ts` | Every 10 min, renews Graph/Google subscriptions that are expiring or in error |
| Mobile app | `apps/mobile/` | Auth, Signal Hub, Feed, Debug screens |

## 4. Data flows

### 4.1 Real-time capture (webhook providers: Slack, Microsoft Graph, Google)

```mermaid
sequenceDiagram
  participant P as Provider
  participant W as /webhooks/*
  participant Q as Queue
  participant PL as Pipeline
  participant C as Connector
  participant DB as Postgres
  P->>W: POST notification
  W->>W: verify (HMAC / clientState / channel token)
  W->>DB: trace "received" (or "rejected")
  W->>Q: enqueue job (trace "queued")
  W-->>P: 2xx immediately
  Q->>PL: process (retries 1s / 5s / 20s)
  opt Graph / Google (notification only)
    PL->>C: resolve(): fetch full item with the user's token
  end
  PL->>C: normalize(raw) → summary, external id, time
  PL->>DB: INSERT captured_signals ON CONFLICT DO NOTHING
  PL->>DB: trace "stored" or "duplicate"
```

Apple Mail uses a long-lived IMAP IDLE connection per user instead of a webhook. Siri/Android
call `POST /v1/capture/:type` with a per-user capture token. Both then join the same queue → pipeline path.

### 4.2 Connecting an OAuth signal

```mermaid
sequenceDiagram
  participant App as Mobile app
  participant API
  participant Prov as Provider (OAuth)
  participant B as Browser
  App->>API: POST /v1/connections/:type/connect
  API-->>App: authorizeUrl (signed state: user + signal, 10 min)
  App->>B: open authorizeUrl
  B->>Prov: user consents
  Prov->>API: GET /oauth/:provider/callback?code&state
  API->>Prov: exchange code → tokens
  API-->>B: confirmation page "Link account X to Omvrti account Y?"
  B->>API: POST /oauth/confirm
  API->>API: tear down old connection, store encrypted tokens
  API->>Prov: create webhook subscription / watch channel
  App->>API: status poll every 5s → "Connected"
```

### 4.3 Demo mode

When a provider's credentials aren't configured (or the user picks demo mode), Connect marks the
signal connected with `is_demo = true`. **Send test event** queues the connector's `sample()` payload
through the exact same pipeline. Only the source of the raw payload differs.

## 5. Database design

PostgreSQL 16+. Schema: [`apps/api/src/db/migrations/001_init.sql`](../apps/api/src/db/migrations/001_init.sql).
It uses a normalized core plus a JSONB payload column: relational integrity for users and tokens, and one table that stores 8 different payload shapes.

```mermaid
erDiagram
  users ||--o{ signal_connections : has
  users ||--o{ captured_signals : owns
  signal_connections ||--o{ captured_signals : produced
  users ||--o{ ingestion_events : traced
  signal_connections ||--o{ ingestion_events : traced
  users {
    uuid id PK
    varchar email UK
    varchar full_name
    text password_hash
    varchar auth_provider_id UK
    timestamptz created_at
  }
  signal_connections {
    uuid id PK
    uuid user_id FK
    varchar signal_type
    varchar status
    text access_token_encrypted
    text refresh_token_encrypted
    varchar webhook_subscription_id
    timestamptz last_synced_at
    bool is_demo
    jsonb metadata
    text last_error
    timestamptz connected_at
    timestamptz updated_at
  }
  captured_signals {
    uuid id PK
    uuid user_id FK
    uuid connection_id FK
    varchar category
    varchar source
    varchar external_event_id
    text summary_text
    jsonb raw_payload
    timestamptz occurred_at
    timestamptz captured_at
  }
  ingestion_events {
    bigserial id PK
    timestamptz created_at
    varchar job_id
    varchar request_id
    uuid user_id FK
    uuid connection_id FK
    varchar signal_type
    varchar stage
    text message
    jsonb detail
  }
```

### Tables

**`users`**: one row per account.
| Column | Notes |
|---|---|
| `email` | unique, lower-cased |
| `password_hash` | bcrypt (cost 10) |
| `auth_provider_id` | unique; `local:<email>` today, later Clerk/Azure AD ids for SSO mapping |

**`signal_connections`**: one row per (user, signal). `UNIQUE (user_id, signal_type)`.
| Column | Notes |
|---|---|
| `signal_type` | CHECK: `slack, teams_msg, outlook_mail, apple_mail, siri, android_voice, gcal, outlook_cal` |
| `status` | CHECK: `connected, disconnected, error`; the UI shows `error` as "Action needed" |
| `access_token_encrypted` / `refresh_token_encrypted` | AES-256-GCM (`v1:iv:tag:ciphertext`); OAuth tokens, Apple app password, or voice capture token |
| `webhook_subscription_id` | Graph subscription id / Google channel id; indexed (webhook lookup) |
| `metadata` | non-secret provider state: account label, Slack team/user, token expiry, `clientState`, Google `syncToken`, capture-token SHA-256 |
| `is_demo`, `last_error`, `connected_at` | demo mode flag; last failure shown in the UI; connect time |

**`captured_signals`**: the unified store. `UNIQUE (user_id, source, external_event_id)` deduplicates
webhook retries and duplicate notifications. Index `(user_id, occurred_at DESC)` serves the feed.
| Column | Notes |
|---|---|
| `category` | CHECK: `messaging, email, voice, calendar` |
| `source` | the signal type |
| `external_event_id` | provider id (calendar ids include the modified time, so each edit is captured) |
| `summary_text` | normalized searchable text (≤ 280 chars) |
| `raw_payload` | full provider payload (JSONB), shown in the app's expandable drawer |
| `occurred_at` / `captured_at` | when it happened at the source / when it was stored |

**`ingestion_events`**: the debugging trace. One row per pipeline step (`received, rejected, ignored,
queued, resolved, stored, duplicate, retry, failed, connection`) with job and request ids. Powers `/debug`.

**`schema_migrations`**: applied migration files (created by the migration runner).

### Isolation and integrity
- Every user-data query filters by `user_id` taken from the JWT or from a connection resolved via a
  verified token/subscription. Covered by tests.
- `ON DELETE CASCADE` from `users`; deleting a connection keeps captured history (`SET NULL`).

## 6. Technology choices

| Layer | Choice | Why | Alternatives considered |
|---|---|---|---|
| Mobile | React Native (Expo) | One codebase for iOS/Android/web; shares TS types with the API | Flutter (no TS sharing), native Swift/Kotlin (twice the effort) |
| Backend | Node + Fastify + TypeScript | Good webhook concurrency; one language end to end; Teams SDKs are JS | Python/FastAPI (breaks shared types) |
| Database | PostgreSQL | Integrity for users/tokens, JSONB for varied payloads, pgvector later | MongoDB (weaker integrity), Firebase (weak cross-signal SQL) |
| Data access | Plain SQL (`pg`) | What you read is what runs; easiest to debug | Prisma / Drizzle |
| Auth | Built-in bcrypt + JWT | Nothing external to set up; transparent | Clerk / Auth0 (planned; isolated in `auth/`) |
| Queue | In-process queue | No Redis to run at 100 users; idempotent inserts make retries safe | BullMQ + Redis (same `JobQueue` interface), Kafka (overkill) |
| Validation | zod (shared) | One schema gives runtime validation and TS types on both sides | JSON Schema, class-validator |
| Monorepo | npm workspaces | Zero extra tooling | Turborepo (can be layered on later) |

## 7. Differences from the original design proposal

| Original proposal | As built | Reason |
|---|---|---|
| Auth0 / Clerk | Built-in bcrypt + JWT | Stakeholder choice: no external account needed; swappable |
| Upstash Redis / BullMQ | In-process queue behind a `JobQueue` interface | Fewer moving parts at 100 users; upgrade path kept |
| Turborepo | npm workspaces | Simpler; Turborepo optional later |
| Supabase / Neon | Local PostgreSQL | Stakeholder choice; any `DATABASE_URL` works |
| Prisma / Drizzle (suggested) | Plain SQL migrations | Debuggability |
| Schema (3 tables) | + `password_hash`, `is_demo`, `metadata`, `last_error`, `connected_at`, `updated_at`; + `ingestion_events` | Built-in auth, demo mode, provider state, debugging |
| Siri via App Intents; Android via App Actions / NotificationListenerService | iOS Shortcut / Android HTTP automation → capture endpoint | Works without a native build; App Intents need `expo prebuild` (future) |
| Teams tab + Glean action | Not built | Phase 1 only (stakeholder decision) |

## 8. Phase 2 reuse (designed, not built)

- **Microsoft Teams personal tab:** a small React web app importing `@omvrti/shared` (API client,
  catalog, types). Teams SSO token exchanged at a new `/v1/auth/teams` endpoint that maps the AAD identity
  to `users.auth_provider_id`. No changes to connectors, pipeline or schema.
- **Glean custom action:** an OpenAPI description of the existing `/v1/connections` and `/v1/signals`
  endpoints, authenticated with a per-user token (same mechanism as voice capture tokens).

## 9. Security

AES-256-GCM tokens at rest · webhook verification (Slack HMAC with a 5-minute window, Graph `clientState`,
Google channel token) · signed, short-lived OAuth state + confirmation page (CSRF) · capture tokens stored
as SHA-256 · parameterized SQL only · log redaction · fail-safe production config · `/debug`
localhost-only. Review checklist: [REVIEW_CHECKLIST.md](REVIEW_CHECKLIST.md).
