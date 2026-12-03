/**
 * The ingestion pipeline. Every signal, real or simulated, goes through processJob():
 *
 *   job ──► (resolve: fetch full payload from provider, notification jobs only)
 *       ──► connector.normalize(raw)
 *       ──► INSERT captured_signals ON CONFLICT DO NOTHING   (dedupe)
 *       ──► trace each step to ingestion_events
 *
 * To debug one signal: set a breakpoint in processJob, or open /debug and filter by jobId.
 */
import { SIGNALS, type SignalType } from '@omvrti/shared';
import { connectors } from '../connectors';
import { getConnectionById, markSynced } from '../db/connections';
import { query } from '../db/pool';
import { trace } from '../lib/trace';

export type IngestJob =
  | { kind: 'raw'; connectionId: string; userId: string; signalType: SignalType; payloads: unknown[]; requestId?: string }
  | { kind: 'notification'; connectionId: string; userId: string; signalType: SignalType; data: unknown; requestId?: string };

export interface ProcessResult {
  stored: number;
  duplicates: number;
  skipped: number;
}

export async function processJob(job: IngestJob, jobId: string): Promise<ProcessResult> {
  const ctx = { userId: job.userId, connectionId: job.connectionId, signalType: job.signalType, jobId, requestId: job.requestId };
  const conn = await getConnectionById(job.connectionId);
  if (!conn || conn.status === 'disconnected') {
    await trace({ ...ctx, stage: 'ignored', message: 'Connection no longer active; job dropped' });
    return { stored: 0, duplicates: 0, skipped: 0 };
  }

  const connector = connectors[job.signalType];
  let payloads: unknown[];
  if (job.kind === 'raw') {
    payloads = job.payloads;
  } else {
    if (!connector.resolve) throw new Error(`Connector ${job.signalType} cannot resolve notifications`);
    payloads = await connector.resolve(conn, job.data);
    await trace({ ...ctx, stage: 'resolved', message: `Fetched ${payloads.length} item(s) from provider`, detail: { data: job.data } });
  }

  const result: ProcessResult = { stored: 0, duplicates: 0, skipped: 0 };
  const category = SIGNALS[job.signalType].category;

  for (const raw of payloads) {
    const n = connector.normalize(raw);
    if (!n) {
      result.skipped++;
      await trace({ ...ctx, stage: 'ignored', message: 'normalize() skipped payload (not a capturable item)', detail: raw });
      continue;
    }
    const { rows } = await query<{ id: string }>(
      `INSERT INTO captured_signals
         (user_id, connection_id, category, source, external_event_id, summary_text, raw_payload, occurred_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (user_id, source, external_event_id) DO NOTHING
       RETURNING id`,
      [job.userId, job.connectionId, category, job.signalType, n.externalEventId, n.summaryText, JSON.stringify(raw), n.occurredAt],
    );
    if (rows[0]) {
      result.stored++;
      await trace({ ...ctx, stage: 'stored', message: n.summaryText, detail: { capturedSignalId: rows[0].id, externalEventId: n.externalEventId } });
    } else {
      result.duplicates++;
      await trace({ ...ctx, stage: 'duplicate', message: `Already captured (${n.externalEventId})` });
    }
  }

  await markSynced(job.connectionId);
  return result;
}
