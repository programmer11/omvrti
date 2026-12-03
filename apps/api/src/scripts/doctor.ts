/**
 * npm run doctor: one command that checks the whole setup and says how to fix each problem.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, configSummary } from '../config';
import { pool } from '../db/pool';

const ok = (m: string) => console.log(`  ✅ ${m}`);
const warn = (m: string, fix?: string) => console.log(`  ⚠️  ${m}${fix ? `\n      → ${fix}` : ''}`);
const fail = (m: string, fix?: string) => {
  process.exitCode = 1;
  console.log(`  ❌ ${m}${fix ? `\n      → ${fix}` : ''}`);
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
console.log('\nOmvrti doctor\n');

console.log('Environment');
existsSync(path.join(root, '.env')) ? ok('.env found') : warn('.env missing; using defaults', 'cp .env.example .env');
Number(process.versions.node.split('.')[0]) >= 20 ? ok(`Node ${process.versions.node}`) : fail(`Node ${process.versions.node} is too old`, 'Install Node 20+');
for (const w of config.warnings) warn(w);

console.log('\nDatabase');
try {
  await pool.query('SELECT 1');
  ok(`Connected to ${configSummary().databaseUrl}`);
  const { rows } = await pool.query(`SELECT to_regclass('public.schema_migrations') AS t`);
  if (!rows[0].t) warn('No migrations applied yet', 'npm run db:migrate   (the API also migrates on start)');
  else {
    const m = await pool.query('SELECT name FROM schema_migrations ORDER BY name');
    ok(`Migrations: ${m.rows.map((r) => r.name).join(', ')}`);
    const c = await pool.query(`SELECT (SELECT COUNT(*) FROM users)::int AS users, (SELECT COUNT(*) FROM captured_signals)::int AS signals`);
    ok(`${c.rows[0].users} users, ${c.rows[0].signals} captured signals`);
  }
} catch (err) {
  fail(`Cannot connect: ${(err as Error).message}`, 'Start Postgres.app (or `docker compose up -d`) and run `createdb omvrti`');
}

console.log('\nProviders (missing = that signal runs in demo mode)');
const p = config.providers;
p.slack ? ok('Slack') : warn('Slack not configured', 'Set SLACK_CLIENT_ID, SLACK_CLIENT_SECRET, SLACK_SIGNING_SECRET');
p.microsoft ? ok('Microsoft Graph (Teams, Outlook mail, Outlook calendar)') : warn('Microsoft not configured', 'Set MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET');
p.google ? ok('Google Calendar') : warn('Google not configured', 'Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET');
ok('Apple Mail (users enter IMAP app-specific password in the app)');
ok('Siri / Android (capture tokens)');

console.log('\nWebhooks');
if (config.publicUrl.startsWith('https://')) {
  ok(`PUBLIC_URL ${config.publicUrl}`);
  try {
    const r = await fetch(`${config.publicUrl}/health`, { signal: AbortSignal.timeout(5000) });
    r.ok ? ok('PUBLIC_URL reaches this API') : warn(`PUBLIC_URL/health returned ${r.status}`, 'Is the API running and the tunnel pointing at the right port?');
  } catch (err) {
    warn(`PUBLIC_URL unreachable (${(err as Error).message})`, 'Start the API and your ngrok tunnel');
  }
} else {
  warn(`PUBLIC_URL is ${config.publicUrl}; providers can't deliver webhooks here`, `ngrok http ${config.PORT}  then set PUBLIC_URL=https://<id>.ngrok-free.app`);
}

console.log('\nRedirect URIs to register with providers:');
for (const prov of ['slack', 'microsoft', 'google']) console.log(`  ${prov.padEnd(9)} ${config.publicUrl}/oauth/${prov}/callback`);
console.log(`  Slack Events Request URL: ${config.publicUrl}/webhooks/slack\n`);

await pool.end();
