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
