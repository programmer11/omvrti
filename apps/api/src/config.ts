/**
 * All configuration is read and validated here, once. Nothing else touches process.env.
 * A bad value stops startup with a readable message instead of failing later at random.
 */
import { config as loadDotenv } from 'dotenv';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { z } from 'zod';

// .env lives at the monorepo root
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
loadDotenv({ path: path.join(root, '.env') });

const empty = (v: unknown) => (v === '' ? undefined : v);
const opt = z.preprocess(empty, z.string().optional());

const Env = z.object({
  // Fail-safe: a missing NODE_ENV means production (strict secrets, no open debug routes).
  // Local dev sets NODE_ENV=development in .env (see .env.example) or via the npm scripts.
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  PORT: z.coerce.number().int().default(4000),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).default('debug'),
  DATABASE_URL: z.string().default('postgres://localhost:5432/omvrti'),
  JWT_SECRET: z.preprocess(empty, z.string().default('dev-only-change-me')),
  JWT_EXPIRES_IN: z.string().default('7d'),
  ENCRYPTION_KEY: opt,
  PUBLIC_URL: opt,
  APP_URL: z.preprocess(empty, z.string().default('http://localhost:8081')),
  DEBUG_ROUTES: z.preprocess(empty, z.enum(['true', 'false']).optional()),

  SLACK_CLIENT_ID: opt,
  SLACK_CLIENT_SECRET: opt,
  SLACK_SIGNING_SECRET: opt,
  MICROSOFT_CLIENT_ID: opt,
  MICROSOFT_CLIENT_SECRET: opt,
  MICROSOFT_TENANT: z.preprocess(empty, z.string().default('common')),
  GOOGLE_CLIENT_ID: opt,
  GOOGLE_CLIENT_SECRET: opt,
});

const parsed = Env.safeParse(process.env);
if (!parsed.success) {
  console.error('\n❌ Invalid configuration in .env:\n');
  for (const issue of parsed.error.issues) console.error(`   • ${issue.path.join('.')}: ${issue.message}`);
  console.error('\n   See .env.example for the expected values.\n');
  process.exit(1);
}
const env = parsed.data;
const isProd = env.NODE_ENV === 'production';

// ---- Hard failures in production, loud warnings in dev -----------------------
function fatal(msg: string): never {
  console.error(`\n❌ ${msg}`);
  console.error(`   NODE_ENV is '${env.NODE_ENV}'${process.env.NODE_ENV ? '' : ' (default when unset)'}. For local development set NODE_ENV=development in .env.\n`);
  process.exit(1);
}
const warnings: string[] = [];
if (env.JWT_SECRET === 'dev-only-change-me') {
  if (isProd) fatal('JWT_SECRET must be set to a long random value in production.');
  warnings.push('JWT_SECRET is the dev default. Set a random value before sharing this deployment.');
}

let encryptionKey: Buffer;
if (env.ENCRYPTION_KEY) {
  encryptionKey = Buffer.from(env.ENCRYPTION_KEY, 'base64');
  if (encryptionKey.length !== 32) {
    console.error('❌ ENCRYPTION_KEY must be 32 bytes, base64-encoded. Generate one with:');
    console.error(`   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`);
    process.exit(1);
  }
} else {
  if (isProd) fatal('ENCRYPTION_KEY must be set in production (32 random bytes, base64).');
  // Deterministic dev key so stored tokens survive restarts; never use in prod.
  encryptionKey = createHash('sha256').update('omvrti-dev-encryption-key').digest();
  warnings.push('ENCRYPTION_KEY not set. Using an insecure, deterministic dev key.');
}

const publicUrl = (env.PUBLIC_URL ?? `http://localhost:${env.PORT}`).replace(/\/$/, '');

export const providers = {
  slack: Boolean(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET && env.SLACK_SIGNING_SECRET),
  microsoft: Boolean(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET),
  google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
  apple: true, // user-supplied IMAP credentials, nothing to configure server-side
  device: true, // capture tokens, nothing to configure
} as const;

if (!env.PUBLIC_URL && (providers.slack || providers.microsoft || providers.google)) {
  warnings.push('PUBLIC_URL is not set. Providers cannot reach localhost for webhooks (use ngrok).');
}

export const config = {
  ...env,
  isProd,
  isTest: env.NODE_ENV === 'test',
  publicUrl,
  encryptionKey,
  debugRoutes: env.DEBUG_ROUTES ? env.DEBUG_ROUTES === 'true' : !isProd,
  /** DEBUG_ROUTES explicitly 'true' → allow remote access to /debug; otherwise localhost only. */
  debugRoutesRemote: env.DEBUG_ROUTES === 'true' && !isProd,
  providers,
  warnings,
};
export type Config = typeof config;

/** Safe-to-print summary (no secrets). Used by /debug and `npm run doctor`. */
export function configSummary() {
  return {
    nodeEnv: config.NODE_ENV,
    port: config.PORT,
    logLevel: config.LOG_LEVEL,
    databaseUrl: config.DATABASE_URL.replace(/:[^:@/]+@/, ':***@'),
    publicUrl: config.publicUrl,
    appUrl: config.APP_URL,
    debugRoutes: config.debugRoutes,
    providers: config.providers,
    warnings: config.warnings,
  };
}
