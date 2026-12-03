-- Omvrti core schema (matches the design doc, plus a few columns for debuggability).
-- Applied by `npm run db:migrate`; recorded in schema_migrations.

CREATE EXTENSION IF NOT EXISTS pgcrypto; -- gen_random_uuid() on older Postgres

-- 1. Core users ---------------------------------------------------------------
CREATE TABLE users (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email            VARCHAR(255) UNIQUE NOT NULL,
    full_name        VARCHAR(255),
    password_hash    TEXT NOT NULL,
    -- 'local:<id>' for built-in auth; later 'clerk:...', 'aad:...' for SSO mapping
    auth_provider_id VARCHAR(255) UNIQUE NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Signal connection status & encrypted credentials --------------------------
CREATE TABLE signal_connections (
    id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    signal_type              VARCHAR(50) NOT NULL CHECK (signal_type IN
                               ('slack','teams_msg','outlook_mail','apple_mail','siri','android_voice','gcal','outlook_cal')),
    status                   VARCHAR(20) NOT NULL DEFAULT 'disconnected'
                               CHECK (status IN ('connected','disconnected','error')),
    access_token_encrypted   TEXT,
    refresh_token_encrypted  TEXT,
    webhook_subscription_id  VARCHAR(255),
    last_synced_at           TIMESTAMPTZ,
    -- Added for debuggability / provider state (not secrets):
    is_demo                  BOOLEAN NOT NULL DEFAULT FALSE,
    metadata                 JSONB NOT NULL DEFAULT '{}'::jsonb,  -- account ids, syncToken, expiry...
    last_error               TEXT,
    connected_at             TIMESTAMPTZ,
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, signal_type)
);
CREATE INDEX signal_connections_subscription_idx ON signal_connections (webhook_subscription_id);

-- 3. Unified captured information ------------------------------------------------
CREATE TABLE captured_signals (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    connection_id      UUID REFERENCES signal_connections(id) ON DELETE SET NULL,
    category           VARCHAR(20) NOT NULL CHECK (category IN ('messaging','email','voice','calendar')),
    source             VARCHAR(50) NOT NULL,
    external_event_id  VARCHAR(255),               -- prevents duplicate webhook processing
    summary_text       TEXT NOT NULL,               -- normalized searchable text
    raw_payload        JSONB NOT NULL,              -- full source-specific payload
    occurred_at        TIMESTAMPTZ NOT NULL,
    captured_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, source, external_event_id)
);
CREATE INDEX captured_signals_feed_idx ON captured_signals (user_id, occurred_at DESC);

-- 4. Ingestion trace (debugging aid) -------------------------------------------------
-- Every step of every webhook/job writes a row, so "why didn't my message show up?"
-- becomes one query:  SELECT * FROM ingestion_events ORDER BY id DESC LIMIT 50;
CREATE TABLE ingestion_events (
    id             BIGSERIAL PRIMARY KEY,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    job_id         VARCHAR(64),
    request_id     VARCHAR(64),
    user_id        UUID REFERENCES users(id) ON DELETE CASCADE,
    connection_id  UUID REFERENCES signal_connections(id) ON DELETE SET NULL,
    signal_type    VARCHAR(50),
    stage          VARCHAR(40) NOT NULL,   -- received | queued | resolved | stored | duplicate | failed | rejected | ...
    message        TEXT NOT NULL,
    detail         JSONB
);
CREATE INDEX ingestion_events_user_idx ON ingestion_events (user_id, id DESC);
