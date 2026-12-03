/**
 * Developer debug surface (enabled when DEBUG_ROUTES=true, the default outside production).
 *
 *   GET  /debug                       auto-refreshing HTML dashboard
 *   GET  /debug/state                 same data as JSON (config, queue, connections, counts)
 *   GET  /debug/trace?userId=&signalType=&jobId=&limit=   ingestion trace rows
 *   POST /debug/simulate/:type        { email } → push a sample payload for that user
 *   POST /debug/renew                 run the subscription-renewal job now
 *
 * No auth, so by default only *direct* localhost requests are served (an ngrok tunnel adds
 * x-forwarded-for, so tunnelled requests count as remote). Set DEBUG_ROUTES=true to allow
 * remote access in dev. Never enabled in production.
 */
import type { FastifyInstance } from 'fastify';
import { SIGNALS, SignalTypeSchema } from '@omvrti/shared';
import { config, configSummary } from '../config';
import { connectors } from '../connectors';
import { appleMailWatcherCount } from '../connectors/appleMail';
import { getConnection } from '../db/connections';
import { query } from '../db/pool';
import { enqueue, ingestQueue } from '../ingestion';
import { AppError, badRequest, notFound, parse } from '../lib/errors';
import { renewSubscriptions } from '../scheduler';
import { z } from 'zod';

async function state() {
  const [counts, conns, users] = await Promise.all([
    query(`SELECT source, COUNT(*)::int AS n, MAX(captured_at) AS last FROM captured_signals GROUP BY source ORDER BY source`),
    query(`SELECT u.email, c.signal_type, c.status, c.is_demo, c.last_error, c.last_synced_at,
                  c.webhook_subscription_id, c.metadata->>'subscriptionExpiresAt' AS sub_expires
           FROM signal_connections c JOIN users u ON u.id = c.user_id
           WHERE c.status <> 'disconnected' ORDER BY u.email, c.signal_type`),
    query(`SELECT COUNT(*)::int AS n FROM users`),
  ]);
  return {
    config: configSummary(),
    queue: ingestQueue.stats(),
    imapWatchers: appleMailWatcherCount(),
    users: users.rows[0].n,
    capturedBySource: counts.rows,
    activeConnections: conns.rows,
  };
}

const TraceQuery = z.object({
  userId: z.string().uuid().optional(),
  signalType: z.string().optional(),
  jobId: z.string().optional(),
  requestId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

async function traceRows(q: z.infer<typeof TraceQuery>) {
  const { rows } = await query(
    `SELECT e.id, e.created_at, e.stage, e.signal_type, e.job_id, e.request_id, e.message, e.detail, u.email
     FROM ingestion_events e LEFT JOIN users u ON u.id = e.user_id
     WHERE ($1::uuid IS NULL OR e.user_id = $1) AND ($2::text IS NULL OR e.signal_type = $2)
       AND ($3::text IS NULL OR e.job_id = $3) AND ($4::text IS NULL OR e.request_id = $4)
     ORDER BY e.id DESC LIMIT $5`,
    [q.userId ?? null, q.signalType ?? null, q.jobId ?? null, q.requestId ?? null, q.limit],
  );
  return rows;
}

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const STAGE_COLOR: Record<string, string> = {
  stored: '#16a34a', duplicate: '#a3a3a3', failed: '#dc2626', rejected: '#dc2626', retry: '#f59e0b',
  queued: '#2563eb', received: '#7c3aed', resolved: '#0891b2', connection: '#0d9488', ignored: '#a3a3a3',
};

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export async function debugRoutes(app: FastifyInstance) {
  app.addHook('onRequest', async (req) => {
    const direct = LOOPBACK.has(req.socket.remoteAddress ?? '') && !req.headers['x-forwarded-for'];
    if (!direct && !config.debugRoutesRemote) {
      throw new AppError(403, 'DEBUG_LOCAL_ONLY', 'Debug routes are only served to localhost. Set DEBUG_ROUTES=true in .env to allow remote access (dev only).');
    }
  });
  app.get('/debug/state', state);
  app.get('/debug/trace', async (req) => traceRows(parse(TraceQuery, req.query)));

  app.post('/debug/simulate/:type', async (req) => {
    const type = parse(SignalTypeSchema, (req.params as any).type);
    const { email } = parse(z.object({ email: z.string().email() }), req.body);
    const { rows } = await query('SELECT id FROM users WHERE email = $1', [email.toLowerCase()]);
    if (!rows[0]) throw notFound(`No user ${email}`);
    const conn = await getConnection(rows[0].id, type);
    if (!conn || conn.status === 'disconnected') throw badRequest(`${email} has not connected ${SIGNALS[type].label}`);
    const jobId = await enqueue({ kind: 'raw', connectionId: conn.id, userId: conn.user_id, signalType: type, payloads: [connectors[type].sample()], requestId: req.id });
    return { queued: true, jobId };
  });

  app.post('/debug/renew', async () => ({ renewed: await renewSubscriptions(true) }));

  app.get('/debug', async (req, reply) => {
    const s = await state();
    const q = parse(TraceQuery, req.query);
    const rows = await traceRows(q);
    const filters = Object.entries(q).filter(([k, v]) => v && k !== 'limit');
    reply.type('text/html');
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Omvrti debug</title><meta http-equiv="refresh" content="5">
<style>
 body{font:13px ui-monospace,Menlo,monospace;margin:0;padding:16px;background:#fafafa;color:#171717}
 h1{font:600 18px system-ui;margin:0 0 4px} h2{font:600 14px system-ui;margin:20px 0 8px}
 .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}
 .card{background:#fff;border:1px solid #e5e5e5;border-radius:8px;padding:12px;overflow:auto}
 table{border-collapse:collapse;width:100%;background:#fff} td,th{border-bottom:1px solid #eee;padding:4px 6px;text-align:left;vertical-align:top}
 th{background:#f5f5f5;position:sticky;top:0} .pill{color:#fff;border-radius:4px;padding:1px 6px;font-size:11px}
 .warn{background:#fef3c7;border:1px solid #f59e0b;padding:8px;border-radius:6px;margin:4px 0}
 a{color:#2563eb} details summary{cursor:pointer;color:#525252} pre{margin:4px 0;white-space:pre-wrap;max-width:600px}
 @media (prefers-color-scheme:dark){body{background:#0a0a0a;color:#e5e5e5}.card,table{background:#171717;border-color:#262626}th{background:#262626}td,th{border-color:#262626}.warn{background:#422006}}
</style></head><body>
<h1>Omvrti API · debug</h1><div style="color:#737373">Auto-refreshes every 5s · <a href="/debug/state">JSON</a> · <a href="/debug/trace">trace JSON</a> · <a href="/health">health</a></div>
${s.config.warnings.map((w) => `<div class="warn">⚠️ ${esc(w)}</div>`).join('')}
<div class="grid" style="margin-top:12px">
 <div class="card"><b>Providers configured</b><br>${Object.entries(s.config.providers).map(([k, v]) => `${v ? '✅' : '⬜'} ${k}`).join('<br>')}<br><small>⬜ = demo mode only</small></div>
 <div class="card"><b>Queue</b><br>waiting ${s.queue.waiting} · active ${s.queue.active}<br>completed ${s.queue.completed} · retried ${s.queue.retried} · failed ${s.queue.failed}
   ${s.queue.recentFailures.map((f) => `<div style="color:#dc2626">${esc(f.at.slice(11, 19))} ${esc(f.jobId)}: ${esc(f.error)}</div>`).join('')}<br>IMAP watchers: ${s.imapWatchers}</div>
 <div class="card"><b>Captured by source</b> (users: ${s.users})<br>${s.capturedBySource.map((r: any) => `${esc(r.source)}: ${r.n}`).join('<br>') || 'none yet'}</div>
 <div class="card"><b>Config</b><br>public: ${esc(s.config.publicUrl)}<br>app: ${esc(s.config.appUrl)}<br>db: ${esc(s.config.databaseUrl)}<br>log: ${esc(s.config.logLevel)}</div>
</div>
<h2>Active connections</h2>
<table><tr><th>user</th><th>signal</th><th>status</th><th>mode</th><th>last sync</th><th>subscription</th><th>last error</th></tr>
${s.activeConnections.map((c: any) => `<tr><td>${esc(c.email)}</td><td>${esc(c.signal_type)}</td><td>${esc(c.status)}</td><td>${c.is_demo ? 'demo' : 'live'}</td><td>${esc(c.last_synced_at?.slice(0, 19))}</td><td>${esc(c.webhook_subscription_id ?? '')}${c.sub_expires ? `<br><small>exp ${esc(c.sub_expires.slice(0, 16))}</small>` : ''}</td><td style="color:#dc2626">${esc(c.last_error ?? '')}</td></tr>`).join('')}
</table>
<h2>Ingestion trace ${filters.length ? `(filtered: ${filters.map(([k, v]) => `${k}=${esc(v)}`).join(', ')} · <a href="/debug">clear</a>)` : '(latest 100)'}</h2>
<table><tr><th>time</th><th>stage</th><th>signal</th><th>user</th><th>job</th><th>req</th><th>message</th></tr>
${rows.map((r: any) => `<tr><td>${esc(r.created_at.slice(11, 23))}</td><td><span class="pill" style="background:${STAGE_COLOR[r.stage] ?? '#525252'}">${esc(r.stage)}</span></td>
<td><a href="/debug?signalType=${esc(r.signal_type)}">${esc(r.signal_type)}</a></td><td>${esc(r.email)}</td>
<td>${r.job_id ? `<a href="/debug?jobId=${esc(r.job_id)}">${esc(r.job_id)}</a>` : ''}</td><td>${r.request_id ? `<a href="/debug?requestId=${esc(r.request_id)}">${esc(r.request_id)}</a>` : ''}</td>
<td>${esc(r.message)}${r.detail ? `<details><summary>detail</summary><pre>${esc(JSON.stringify(r.detail, null, 2))}</pre></details>` : ''}</td></tr>`).join('')}
</table></body></html>`;
  });
}
