/** Activity feed: GET /v1/signals (filter + cursor pagination) and GET /v1/signals/stats. */
import type { FastifyInstance } from 'fastify';
import { FeedQuery, type CapturedSignal, type FeedResponse } from '@omvrti/shared';
import { authenticate } from '../auth';
import { query } from '../db/pool';
import { parse } from '../lib/errors';

interface Row {
  id: string;
  category: CapturedSignal['category'];
  source: CapturedSignal['source'];
  external_event_id: string | null;
  summary_text: string;
  raw_payload: unknown;
  occurred_at: string;
  captured_at: string;
}

export async function signalRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);

  app.get('/v1/signals', async (req): Promise<FeedResponse> => {
    const q = parse(FeedQuery, req.query);
    const { rows } = await query<Row>(
      `SELECT id, category, source, external_event_id, summary_text, raw_payload, occurred_at, captured_at
       FROM captured_signals
       WHERE user_id = $1
         AND ($2::text IS NULL OR category = $2)
         AND ($3::text IS NULL OR source = $3)
         AND ($4::text IS NULL OR summary_text ILIKE '%' || $4 || '%')
         -- keyset pagination on (occurred_at, id) so rows sharing a timestamp are never skipped
         AND ($5::timestamptz IS NULL OR (occurred_at, id) < ($5::timestamptz, COALESCE($6::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
       ORDER BY occurred_at DESC, id DESC
       LIMIT $7`,
      [req.user!.id, q.category ?? null, q.source ?? null, q.q ?? null, q.before ?? null, q.beforeId ?? null, q.limit],
    );
    const items = rows.map((r) => ({
      id: r.id,
      category: r.category,
      source: r.source,
      externalEventId: r.external_event_id,
      summaryText: r.summary_text,
      rawPayload: r.raw_payload,
      occurredAt: r.occurred_at,
      capturedAt: r.captured_at,
    }));
    const last = items.length === q.limit ? items[items.length - 1]! : null;
    return { items, nextBefore: last?.occurredAt ?? null, nextBeforeId: last?.id ?? null };
  });

  app.get('/v1/signals/stats', async (req) => {
    const { rows } = await query<{ source: string; n: string }>(
      'SELECT source, COUNT(*) AS n FROM captured_signals WHERE user_id = $1 GROUP BY source',
      [req.user!.id],
    );
    const bySource = Object.fromEntries(rows.map((r) => [r.source, Number(r.n)]));
    return { bySource, total: rows.reduce((s, r) => s + Number(r.n), 0) };
  });
}
