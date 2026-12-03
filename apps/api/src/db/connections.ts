/**
 * Data access for signal_connections. All SQL for this table lives here.
 */
import { SIGNALS, SIGNAL_TYPES, type Connection, type SignalType } from '@omvrti/shared';
import { query } from './pool';

export interface ConnectionRow {
  id: string;
  user_id: string;
  signal_type: SignalType;
  status: 'connected' | 'disconnected' | 'error';
  access_token_encrypted: string | null;
  refresh_token_encrypted: string | null;
  webhook_subscription_id: string | null;
  last_synced_at: string | null;
  is_demo: boolean;
  metadata: ConnectionMetadata;
  last_error: string | null;
  connected_at: string | null;
  updated_at: string;
}

/** Non-secret provider state. Secrets go in the *_encrypted columns only. */
export interface ConnectionMetadata {
  accountId?: string; // provider user id (Slack user id, Graph user id, Google email)
  accountLabel?: string; // display name/email shown in the app
  teamId?: string; // Slack workspace
  tokenExpiresAt?: string; // ISO; access-token expiry, for refresh
  clientState?: string; // shared secret echoed back by Graph/Google webhooks
  subscriptionExpiresAt?: string;
  resourceId?: string; // Google channel resource id (needed to stop a channel)
  syncToken?: string; // Google incremental sync token
  tokenHash?: string; // Siri/Android capture token hash (lookup)
  imapHost?: string;
  imapPort?: number;
  [key: string]: unknown;
}

const COLUMNS = `id, user_id, signal_type, status, access_token_encrypted, refresh_token_encrypted,
  webhook_subscription_id, last_synced_at, is_demo, metadata, last_error, connected_at, updated_at`;

export async function getConnection(userId: string, type: SignalType): Promise<ConnectionRow | null> {
  const { rows } = await query<ConnectionRow>(
    `SELECT ${COLUMNS} FROM signal_connections WHERE user_id = $1 AND signal_type = $2`,
    [userId, type],
  );
  return rows[0] ?? null;
}

export async function getConnectionById(id: string): Promise<ConnectionRow | null> {
  const { rows } = await query<ConnectionRow>(`SELECT ${COLUMNS} FROM signal_connections WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function listConnections(userId: string): Promise<ConnectionRow[]> {
  const { rows } = await query<ConnectionRow>(`SELECT ${COLUMNS} FROM signal_connections WHERE user_id = $1`, [userId]);
  return rows;
}

export async function findBySubscriptionId(subscriptionId: string): Promise<ConnectionRow | null> {
  const { rows } = await query<ConnectionRow>(
    `SELECT ${COLUMNS} FROM signal_connections WHERE webhook_subscription_id = $1 AND status <> 'disconnected'`,
    [subscriptionId],
  );
  return rows[0] ?? null;
}

export async function findByMetadata(type: SignalType, match: Record<string, string>): Promise<ConnectionRow[]> {
  const { rows } = await query<ConnectionRow>(
    `SELECT ${COLUMNS} FROM signal_connections
     WHERE signal_type = $1 AND status <> 'disconnected' AND metadata @> $2::jsonb`,
    [type, JSON.stringify(match)],
  );
  return rows;
}

export async function listActive(type?: SignalType): Promise<ConnectionRow[]> {
  const { rows } = await query<ConnectionRow>(
    `SELECT ${COLUMNS} FROM signal_connections
     WHERE status <> 'disconnected' AND is_demo = FALSE AND ($1::text IS NULL OR signal_type = $1)`,
    [type ?? null],
  );
  return rows;
}

export interface UpsertConnected {
  userId: string;
  type: SignalType;
  isDemo: boolean;
  accessTokenEncrypted?: string | null;
  refreshTokenEncrypted?: string | null;
  metadata?: ConnectionMetadata;
}

/** Mark a signal connected, creating the row if needed. Replaces any previous credentials. */
export async function upsertConnected(u: UpsertConnected): Promise<ConnectionRow> {
  const { rows } = await query<ConnectionRow>(
    `INSERT INTO signal_connections
       (user_id, signal_type, status, is_demo, access_token_encrypted, refresh_token_encrypted, metadata,
        connected_at, last_error, webhook_subscription_id, updated_at)
     VALUES ($1, $2, 'connected', $3, $4, $5, $6, NOW(), NULL, NULL, NOW())
     ON CONFLICT (user_id, signal_type) DO UPDATE SET
       status = 'connected', is_demo = EXCLUDED.is_demo,
       access_token_encrypted = EXCLUDED.access_token_encrypted,
       refresh_token_encrypted = EXCLUDED.refresh_token_encrypted,
       metadata = EXCLUDED.metadata, connected_at = NOW(), last_error = NULL,
       webhook_subscription_id = NULL, updated_at = NOW()
     RETURNING ${COLUMNS}`,
    [u.userId, u.type, u.isDemo, u.accessTokenEncrypted ?? null, u.refreshTokenEncrypted ?? null, JSON.stringify(u.metadata ?? {})],
  );
  return rows[0]!;
}

export async function markDisconnected(id: string): Promise<ConnectionRow> {
  const { rows } = await query<ConnectionRow>(
    `UPDATE signal_connections SET status = 'disconnected', access_token_encrypted = NULL,
       refresh_token_encrypted = NULL, webhook_subscription_id = NULL, last_error = NULL,
       metadata = '{}'::jsonb, is_demo = FALSE, updated_at = NOW()
     WHERE id = $1 RETURNING ${COLUMNS}`,
    [id],
  );
  return rows[0]!;
}

export async function markError(id: string, message: string): Promise<void> {
  await query(`UPDATE signal_connections SET status = 'error', last_error = $2, updated_at = NOW() WHERE id = $1`, [
    id,
    message.slice(0, 1000),
  ]);
}

/** Record a non-fatal problem without flipping status (e.g. one failed job). */
export async function setLastError(id: string, message: string | null): Promise<void> {
  await query(`UPDATE signal_connections SET last_error = $2, updated_at = NOW() WHERE id = $1`, [
    id,
    message?.slice(0, 1000) ?? null,
  ]);
}

/** A previously failing connection works again (e.g. subscription renewal succeeded). */
export async function clearError(id: string): Promise<void> {
  await query(`UPDATE signal_connections SET status = 'connected', last_error = NULL, updated_at = NOW() WHERE id = $1 AND status <> 'disconnected'`, [id]);
}

export async function markSynced(id: string): Promise<void> {
  await query(
    `UPDATE signal_connections SET last_synced_at = NOW(),
       status = CASE WHEN status = 'error' THEN 'connected' ELSE status END,
       last_error = NULL, updated_at = NOW()
     WHERE id = $1`,
    [id],
  );
}

/** Shallow-merge keys into metadata (and optionally set the subscription id / tokens). */
export async function patchConnection(
  id: string,
  patch: {
    metadata?: ConnectionMetadata;
    webhookSubscriptionId?: string | null;
    accessTokenEncrypted?: string;
    refreshTokenEncrypted?: string;
  },
): Promise<void> {
  await query(
    `UPDATE signal_connections SET
       metadata = metadata || $2::jsonb,
       webhook_subscription_id = CASE WHEN $3::boolean THEN $4 ELSE webhook_subscription_id END,
       access_token_encrypted = COALESCE($5, access_token_encrypted),
       refresh_token_encrypted = COALESCE($6, refresh_token_encrypted),
       updated_at = NOW()
     WHERE id = $1`,
    [
      id,
      JSON.stringify(patch.metadata ?? {}),
      patch.webhookSubscriptionId !== undefined,
      patch.webhookSubscriptionId ?? null,
      patch.accessTokenEncrypted ?? null,
      patch.refreshTokenEncrypted ?? null,
    ],
  );
}

/** Row -> API DTO. Never exposes tokens. Missing rows show as "disconnected". */
export function toConnectionDto(type: SignalType, row: ConnectionRow | undefined | null): Connection {
  const details: Record<string, string> = {};
  if (row?.metadata.accountLabel) details.account = row.metadata.accountLabel;
  if (row?.webhook_subscription_id) details.subscription = row.webhook_subscription_id;
  if (row?.metadata.subscriptionExpiresAt) details.subscriptionExpiresAt = row.metadata.subscriptionExpiresAt;
  if (SIGNALS[type].authKind === 'device' && row?.status === 'connected') details.capture = 'token issued';
  return {
    signalType: type,
    status: row?.status ?? 'disconnected',
    demo: row?.is_demo ?? false,
    lastSyncedAt: row?.last_synced_at ?? null,
    lastError: row?.last_error ?? null,
    connectedAt: row?.status === 'disconnected' ? null : (row?.connected_at ?? null),
    details,
  };
}

export async function listConnectionDtos(userId: string): Promise<Connection[]> {
  const rows = await listConnections(userId);
  const byType = new Map(rows.map((r) => [r.signal_type, r]));
  return SIGNAL_TYPES.map((t) => toConnectionDto(t, byType.get(t)));
}
