/**
 * npm run loadtest: checks the "up to 100 users" target against a running API.
 *
 *   npm run loadtest                    # 100 users (default)
 *   npm run loadtest -- --users=200     # more users
 *   npm run loadtest -- --keep          # keep the load-test users afterwards (for inspection)
 *
 * What it does, all through the public HTTP API (the same calls the app makes):
 *   1. registers N users and connects 6 demo signals + Siri (real capture token) for each;
 *   2. fires a burst: 5 test events + 5 voice captures per user, plus 2 retried captures per user
 *      with the same clientId (must be stored once);
 *   3. waits for the ingestion queue to drain, then checks every user's feed has exactly the
 *      expected items and nothing belonging to another user;
 *   4. measures capture → visible-in-feed latency, and feed read latency under concurrent reads.
 * Users are created as loadtest.<run>.<n>@omvrti.dev and deleted at the end (cascades to their data).
 * Needs the API running (npm run dev:api) with debug routes enabled (the default in development).
 */
import { randomUUID } from 'node:crypto';
import { config } from '../config';
import { pool, query } from '../db/pool';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}`));
const USERS = Number(arg('users')?.split('=')[1] ?? 100);
const KEEP = Boolean(arg('keep'));
const API = `http://localhost:${config.PORT}`;
const RUN = Date.now().toString(36);
const PASSWORD = 'loadtest-password-1';
const DEMO_SIGNALS = ['slack', 'teams_msg', 'outlook_mail', 'outlook_cal', 'gcal', 'apple_mail'] as const;
const TEST_EVENT_SIGNALS = ['slack', 'teams_msg', 'outlook_mail', 'outlook_cal', 'gcal'] as const; // 5 per user
const CAPTURES_PER_USER = 5;
const RETRIES_PER_USER = 2;
const HTTP_CONCURRENCY = 50;

type User = { i: number; email: string; token: string; id: string; captureToken: string };
const timings: Record<string, number[]> = {};
const errors: string[] = [];

async function call(label: string, method: string, path: string, body?: unknown, token?: string) {
  const t0 = performance.now();
  const res = await fetch(API + path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const ms = performance.now() - t0;
  (timings[label] ??= []).push(ms);
  const json: any = await res.json().catch(() => null);
  if (!res.ok) {
    errors.push(`${label} ${res.status}: ${json?.error?.code ?? ''} ${json?.error?.message ?? ''}`.trim());
    throw new Error(`${label} failed (${res.status})`);
  }
  return json;
}

/** Run tasks with at most `n` in flight. */
async function pool_<T>(items: T[], n: number, fn: (item: T) => Promise<unknown>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item).catch(() => {}); // failures are recorded in `errors`
    }
  }));
}

const pct = (xs: number[], p: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const fmt = (n: number) => (Number.isFinite(n) ? `${Math.round(n)} ms` : '-');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tag = (u: User) => `lt-${RUN}-${u.i}`;

async function queueIdle(timeoutMs = 120_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const s: any = await (await fetch(`${API}/debug/state`)).json();
    if (s.queue.waiting === 0 && s.queue.active === 0) return s.queue;
    await sleep(100);
  }
  throw new Error('queue did not drain in time');
}

async function cleanup() {
  const { rowCount } = await query(`DELETE FROM users WHERE email LIKE 'loadtest.%@omvrti.dev'`);
  return rowCount ?? 0;
}

async function main() {
  const health: any = await fetch(`${API}/health`).then((r) => r.json()).catch(() => null);
  if (!health?.ok) throw new Error(`API not reachable at ${API}: start it with npm run dev:api`);
  if (!(await fetch(`${API}/debug/state`)).ok) throw new Error('Debug routes are disabled; the load test needs /debug/state to watch the queue');
  const leftovers = await cleanup();
  if (leftovers) console.log(`(removed ${leftovers} users left over from an earlier run)`);
  const before = ((await (await fetch(`${API}/debug/state`)).json()) as any).queue;

  console.log(`\nOmvrti load test: ${USERS} users against ${API}\n`);

  // 1. Users and connections
  let t = performance.now();
  const users: User[] = [];
  await pool_([...Array(USERS).keys()], HTTP_CONCURRENCY, async (i) => {
    const email = `loadtest.${RUN}.${i}@omvrti.dev`;
    const auth = await call('register', 'POST', '/v1/auth/register', { email, password: PASSWORD, fullName: `Load Test ${i}` });
    users.push({ i, email, token: auth.token, id: auth.user.id, captureToken: '' });
  });
  const tRegister = performance.now() - t;

  t = performance.now();
  await pool_(users.flatMap((u) => [...DEMO_SIGNALS.map((s) => ({ u, s })), { u, s: 'siri' as const }]), HTTP_CONCURRENCY, async ({ u, s }) => {
    const res = await call('connect', 'POST', `/v1/connections/${s}/connect`, s === 'siri' ? {} : { demo: true }, u.token);
    if (s === 'siri') u.captureToken = res.captureToken;
  });
  const tConnect = performance.now() - t;
  await queueIdle();

  // 2. Burst: test events + voice captures + retried captures (same clientId)
  type Job = { kind: 'test'; u: User; s: string } | { kind: 'capture'; u: User; k: number; clientId: string };
  const jobs: Job[] = [];
  for (const u of users) {
    for (const s of TEST_EVENT_SIGNALS) jobs.push({ kind: 'test', u, s });
    for (let k = 0; k < CAPTURES_PER_USER; k++) jobs.push({ kind: 'capture', u, k, clientId: `${tag(u)}-${k}` });
  }
  for (const u of users) for (let k = 0; k < RETRIES_PER_USER; k++) jobs.push({ kind: 'capture', u, k, clientId: `${tag(u)}-${k}` }); // retries
  jobs.sort(() => Math.random() - 0.5); // interleave users and kinds, like real traffic

  t = performance.now();
  await pool_(jobs, HTTP_CONCURRENCY, (j) =>
    j.kind === 'test'
      ? call('test-event', 'POST', `/v1/connections/${j.s}/test-event`, undefined, j.u.token)
      : call('capture', 'POST', '/v1/capture/siri', { text: `${tag(j.u)} note ${j.k}`, clientId: j.clientId, token: j.u.captureToken }),
  );
  const tAccept = performance.now() - t;
  const q = await queueIdle();
  const tDrain = performance.now() - t;

  // 3. Correctness: every user sees exactly their own items, retries stored once
  const expectedPerUser = TEST_EVENT_SIGNALS.length + CAPTURES_PER_USER;
  let wrongCount = 0, leaked = 0, dupVoice = 0;
  await pool_(users, HTTP_CONCURRENCY, async (u) => {
    const feed = await call('feed-verify', 'GET', '/v1/signals?limit=100', undefined, u.token);
    const voice = feed.items.filter((x: any) => x.source === 'siri');
    if (feed.items.length !== expectedPerUser) wrongCount++;
    if (feed.items.some((x: any) => /lt-[a-z0-9]+-\d+/.test(x.summaryText) && !x.summaryText.includes(`${tag(u)} `))) leaked++;
    if (new Set(voice.map((x: any) => x.summaryText)).size !== voice.length) dupVoice++;
  });
  const failedJobs = q.failed - before.failed;

  // 4a. Capture → visible in feed (system idle)
  const lat: number[] = [];
  for (const u of users.slice(0, 20)) {
    const text = `${tag(u)} latency ${randomUUID().slice(0, 8)}`;
    const t0 = performance.now();
    await call('capture', 'POST', '/v1/capture/siri', { text, token: u.captureToken });
    for (;;) {
      const f = await call('feed-poll', 'GET', '/v1/signals?source=siri&limit=1', undefined, u.token);
      if (f.items[0]?.summaryText.includes(text)) break;
      if (performance.now() - t0 > 10_000) { errors.push('capture not visible within 10s'); break; }
      await sleep(25);
    }
    lat.push(performance.now() - t0);
  }

  // 4b. Feed reads: every user loads the feed 10 times, concurrently
  timings['feed-read'] = [];
  t = performance.now();
  await pool_(users.flatMap((u) => Array(10).fill(u)), HTTP_CONCURRENCY, (u: User) => call('feed-read', 'GET', '/v1/signals?limit=30', undefined, u.token));
  const tReads = performance.now() - t;
  const reads = timings['feed-read'].length;

  // Report
  const accepted = jobs.length;
  const row = (name: string, xs: number[] = []) => `| ${name.padEnd(26)} | ${String(xs.length).padStart(5)} | ${fmt(pct(xs, 50)).padStart(7)} | ${fmt(pct(xs, 95)).padStart(7)} | ${fmt(pct(xs, 99)).padStart(7)} |`;
  console.log('| Step                       |   n   |   p50   |   p95   |   p99   |');
  console.log('|----------------------------|-------|---------|---------|---------|');
  console.log(row('register', timings.register));
  console.log(row('connect signal', timings.connect));
  console.log(row('test event (accept)', timings['test-event']));
  console.log(row('voice capture (accept)', timings.capture));
  console.log(row(`feed read (${users.length} users x10)`, timings['feed-read']));
  console.log(row('capture → visible in feed', lat));
  console.log('');
  console.log(`Users registered:   ${users.length}/${USERS} in ${(tRegister / 1000).toFixed(1)}s; ${users.length * (DEMO_SIGNALS.length + 1)} connections in ${(tConnect / 1000).toFixed(1)}s`);
  console.log(`Burst:              ${accepted} requests (${users.length * RETRIES_PER_USER} are retries) accepted in ${(tAccept / 1000).toFixed(1)}s (${Math.round(accepted / (tAccept / 1000))} req/s); queue drained after ${(tDrain / 1000).toFixed(1)}s`);
  console.log(`Feed reads:         ${reads} in ${(tReads / 1000).toFixed(1)}s (${Math.round(reads / (tReads / 1000))} req/s)`);
  console.log('');
  const checks: [string, boolean][] = [
    [`every user has exactly ${expectedPerUser} items (${wrongCount} wrong)`, wrongCount === 0],
    [`no user sees another user's items (${leaked} leaks)`, leaked === 0],
    [`retried captures stored once (${dupVoice} users with duplicates)`, dupVoice === 0],
    [`no failed ingestion jobs (${failedJobs} failed)`, failedJobs === 0],
    [`no HTTP errors (${errors.length})`, errors.length === 0],
  ];
  for (const [label, okay] of checks) console.log(`${okay ? '✅' : '❌'} ${label}`);
  if (errors.length) console.log('\nFirst errors:\n  ' + [...new Set(errors)].slice(0, 5).join('\n  '));

  if (!KEEP) console.log(`\nCleaned up ${await cleanup()} load-test users (and their data).`);
  await pool.end();
  process.exit(checks.every(([, okay]) => okay) ? 0 : 1);
}

main().catch(async (err) => {
  console.error('\n❌', (err as Error).message);
  if (errors.length) console.error('  ' + [...new Set(errors)].slice(0, 5).join('\n  '));
  if (!KEEP) await cleanup().catch(() => {});
  await pool.end().catch(() => {});
  process.exit(1);
});
