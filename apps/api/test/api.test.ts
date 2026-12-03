/**
 * End-to-end API tests against a real Postgres (omvrti_test), via app.inject().
 * Covers register/login, demo connect, simulator → pipeline → feed, dedupe, voice capture,
 * Slack signature checks and tenant isolation.
 *   createdb omvrti_test   (once)
 */
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { config } from '../src/config';
import { migrate, resetDatabase } from '../src/db/migrate';
import { pool } from '../src/db/pool';
import { ingestQueue } from '../src/ingestion';

let app: Awaited<ReturnType<typeof buildApp>>;

async function register(email: string) {
  const res = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { email, password: 'password123' } });
  expect(res.statusCode).toBe(201);
  return res.json().token as string;
}
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

beforeAll(async () => {
  await resetDatabase();
  await migrate();
  app = await buildApp();
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

describe('auth', () => {
  it('registers, rejects duplicates, logs in, returns structured errors', async () => {
    await register('a@test.dev');
    const dup = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { email: 'a@test.dev', password: 'password123' } });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toMatchObject({ code: 'CONFLICT' });
    expect(dup.json().error.requestId).toBeTruthy();
    expect(dup.headers['x-request-id']).toBe(dup.json().error.requestId);

    const bad = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'a@test.dev', password: 'nope' } });
    expect(bad.statusCode).toBe(401);
    const good = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'A@test.dev', password: 'password123' } });
    expect(good.statusCode).toBe(200);
    const short = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { email: 'x@test.dev', password: '1' } });
    expect(short.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('requires a token for protected routes', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/connections' });
    expect(res.statusCode).toBe(401);
  });
});

describe('connections + ingestion', () => {
  it('lists all 8 signals as disconnected for a new user', async () => {
    const token = await register('b@test.dev');
    const res = await app.inject({ method: 'GET', url: '/v1/connections', headers: auth(token) });
    expect(res.json().connections).toHaveLength(8);
    expect(res.json().connections.every((c: any) => c.status === 'disconnected')).toBe(true);
  });

  it('demo-connects, simulates an event, shows it in the feed, then disconnects', async () => {
    const token = await register('c@test.dev');
    const c = await app.inject({ method: 'POST', url: '/v1/connections/slack/connect', headers: auth(token), payload: {} });
    expect(c.json()).toMatchObject({ mode: 'connected', connection: { status: 'connected', demo: true } });

    const t = await app.inject({ method: 'POST', url: '/v1/connections/slack/test-event', headers: auth(token) });
    expect(t.json().queued).toBe(true);
    await ingestQueue.drain();

    const feed = await app.inject({ method: 'GET', url: '/v1/signals?source=slack', headers: auth(token) });
    expect(feed.json().items).toHaveLength(1);
    expect(feed.json().items[0]).toMatchObject({ source: 'slack', category: 'messaging' });

    const d = await app.inject({ method: 'POST', url: '/v1/connections/slack/disconnect', headers: auth(token) });
    expect(d.json().connection.status).toBe('disconnected');
    const t2 = await app.inject({ method: 'POST', url: '/v1/connections/slack/test-event', headers: auth(token) });
    expect(t2.statusCode).toBe(400);
  });

  it('voice capture: token auth, idempotent clientId, tenant isolation', async () => {
    const alice = await register('alice@test.dev');
    const bob = await register('bob@test.dev');
    const c = await app.inject({ method: 'POST', url: '/v1/connections/siri/connect', headers: auth(alice), payload: { demo: false } });
    const captureToken = c.json().captureToken;
    expect(captureToken).toBeTruthy();

    const send = () =>
      app.inject({ method: 'POST', url: '/v1/capture/siri', headers: auth(captureToken), payload: { text: 'Buy milk', clientId: 'same-id' } });
    expect((await send()).statusCode).toBe(202);
    expect((await send()).statusCode).toBe(202);
    await ingestQueue.drain();

    const aliceFeed = await app.inject({ method: 'GET', url: '/v1/signals', headers: auth(alice) });
    expect(aliceFeed.json().items).toHaveLength(1); // duplicate dropped
    expect(aliceFeed.json().items[0].summaryText).toBe('Voice note: Buy milk');
    const bobFeed = await app.inject({ method: 'GET', url: '/v1/signals', headers: auth(bob) });
    expect(bobFeed.json().items).toHaveLength(0);

    const badToken = await app.inject({ method: 'POST', url: '/v1/capture/siri', headers: auth('nope'), payload: { text: 'x' } });
    expect(badToken.statusCode).toBe(401);

    // Token in the JSON body instead of a header (iOS Shortcuts fallback)
    const viaBody = await app.inject({ method: 'POST', url: '/v1/capture/siri', payload: { text: 'Call Sam', token: captureToken } });
    expect(viaBody.statusCode).toBe(202);
    const badBodyToken = await app.inject({ method: 'POST', url: '/v1/capture/siri', payload: { text: 'x', token: 'nope' } });
    expect(badBodyToken.statusCode).toBe(401);
    const noToken = await app.inject({ method: 'POST', url: '/v1/capture/siri', payload: { text: 'x' } });
    expect(noToken.statusCode).toBe(401);
  });

  it('records the trace for every step', async () => {
    const { rows } = await pool.query(`SELECT DISTINCT stage FROM ingestion_events`);
    const stages = rows.map((r) => r.stage);
    expect(stages).toEqual(expect.arrayContaining(['queued', 'stored', 'duplicate', 'connection', 'rejected']));
  });
});

describe('slack webhook signature', () => {
  it('rejects unsigned requests and accepts correctly signed ones', async () => {
    const unsigned = await app.inject({ method: 'POST', url: '/webhooks/slack', payload: { type: 'url_verification', challenge: 'x' } });
    expect(unsigned.statusCode).toBe(401);

    (config as any).SLACK_SIGNING_SECRET = 'test-secret';
    const body = JSON.stringify({ type: 'url_verification', challenge: 'abc' });
    const ts = Math.floor(Date.now() / 1000).toString();
    const sig = `v0=${createHmac('sha256', 'test-secret').update(`v0:${ts}:${body}`).digest('hex')}`;
    const signed = await app.inject({
      method: 'POST', url: '/webhooks/slack', payload: body,
      headers: { 'content-type': 'application/json', 'x-slack-request-timestamp': ts, 'x-slack-signature': sig },
    });
    expect(signed.json()).toEqual({ challenge: 'abc' });
    (config as any).SLACK_SIGNING_SECRET = undefined;
  });

  it('echoes the Microsoft Graph validation token', async () => {
    const res = await app.inject({ method: 'POST', url: '/webhooks/microsoft?validationToken=hello', headers: { 'content-type': 'text/plain' }, payload: '' });
    expect(res.body).toBe('hello');
  });
});

// ---- Regression tests for findings from the /code-review pass (docs/AI_DEVELOPMENT.md) ----
describe('code-review regressions', () => {
  it('feed pagination does not skip rows that share a timestamp', async () => {
    const token = await register('page@test.dev');
    await app.inject({ method: 'POST', url: '/v1/connections/siri/connect', headers: auth(token), payload: {} });
    const { rows } = await pool.query(`SELECT id, user_id FROM signal_connections WHERE signal_type='siri' AND user_id = (SELECT id FROM users WHERE email='page@test.dev')`);
    const sameTime = '2026-01-01T00:00:00.000Z';
    for (let i = 0; i < 5; i++) {
      await pool.query(
        `INSERT INTO captured_signals (user_id, connection_id, category, source, external_event_id, summary_text, raw_payload, occurred_at)
         VALUES ($1,$2,'voice','siri',$3,$4,'{}',$5)`,
        [rows[0].user_id, rows[0].id, `same-${i}`, `note ${i}`, sameTime],
      );
    }
    const seen = new Set<string>();
    let url = '/v1/signals?limit=2';
    for (let guard = 0; guard < 10; guard++) {
      const page = (await app.inject({ method: 'GET', url, headers: auth(token) })).json();
      page.items.forEach((i: any) => seen.add(i.id));
      if (!page.nextBefore) break;
      url = `/v1/signals?limit=2&before=${encodeURIComponent(page.nextBefore)}&beforeId=${page.nextBeforeId}`;
    }
    expect(seen.size).toBe(5);
  });

  it('voice normalize() is pure: same raw payload → same dedupe key', async () => {
    const { connectors } = await import('../src/connectors');
    const raw = { text: 'hi', kind: 'note', clientId: 'fixed', device: 'siri', receivedAt: '2026-01-01T00:00:00Z' };
    expect(connectors.siri.normalize(raw)!.externalEventId).toBe(connectors.siri.normalize(raw)!.externalEventId);
  });

  it('SQL param logging redacts encrypted tokens and bcrypt hashes', async () => {
    const { redactParams } = await import('../src/db/pool');
    expect(redactParams(['v1:abc:def:ghi', '$2a$10$hash', 'plain', 3])).toEqual(['[redacted]', '[redacted]', 'plain', 3]);
  });

  it('debug routes refuse tunnelled/remote requests by default', async () => {
    const local = await app.inject({ method: 'GET', url: '/debug/state' });
    expect(local.statusCode).toBe(200);
    const remote = await app.inject({ method: 'GET', url: '/debug/state', headers: { 'x-forwarded-for': '203.0.113.9' } });
    expect(remote.statusCode).toBe(403);
    expect(remote.json().error.code).toBe('DEBUG_LOCAL_ONLY');
  });

  it('OAuth confirmation links are single-use / expire', async () => {
    const res = await app.inject({ method: 'POST', url: '/oauth/confirm', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'pending=nope&action=confirm' });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('already used or expired');
  });

  it('Slack rejections use the standard error shape', async () => {
    const res = await app.inject({ method: 'POST', url: '/webhooks/slack', payload: {} });
    expect(res.json().error).toMatchObject({ code: 'WEBHOOK_REJECTED' });
    expect(res.json().error.requestId).toBeTruthy();
  });
});
