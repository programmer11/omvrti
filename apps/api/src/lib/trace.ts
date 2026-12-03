/**
 * Ingestion trace: persists each pipeline step to the `ingestion_events` table and mirrors
 * it to the log. Seen in three places:
 *   • the API console (pretty logs)
 *   • http://localhost:4000/debug (auto-refreshing dashboard)
 *   • SQL: SELECT * FROM ingestion_events ORDER BY id DESC LIMIT 50;
 */
import { query } from '../db/pool';
import { logger } from './logger';

export type TraceStage =
  | 'received' // webhook / capture call arrived
  | 'rejected' // failed signature/validation check
  | 'ignored' // valid but not relevant (e.g. bot message, unknown subscription)
  | 'queued'
  | 'resolved' // fetched full resource from provider
  | 'stored'
  | 'duplicate'
  | 'retry'
  | 'failed'
  | 'connection'; // connect / disconnect / subscription lifecycle

export interface TraceInput {
  stage: TraceStage;
  message: string;
  userId?: string | null;
  connectionId?: string | null;
  signalType?: string | null;
  jobId?: string | null;
  requestId?: string | null;
  detail?: unknown;
}

export async function trace(t: TraceInput): Promise<void> {
  const level = t.stage === 'failed' || t.stage === 'rejected' ? 'warn' : 'debug';
  logger[level](
    { stage: t.stage, signal: t.signalType, userId: t.userId, jobId: t.jobId, reqId: t.requestId, detail: t.detail },
    `[trace] ${t.message}`,
  );
  try {
    await query(
      `INSERT INTO ingestion_events (job_id, request_id, user_id, connection_id, signal_type, stage, message, detail)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        t.jobId ?? null,
        t.requestId ?? null,
        t.userId ?? null,
        t.connectionId ?? null,
        t.signalType ?? null,
        t.stage,
        t.message,
        t.detail === undefined ? null : JSON.stringify(t.detail),
      ],
    );
  } catch (err) {
    // Tracing must never break ingestion.
    logger.error({ err }, 'Failed to write ingestion trace');
  }
}
