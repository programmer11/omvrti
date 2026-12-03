/**
 * npm run db:seed
 * Creates demo@omvrti.dev / password123, connects all 8 signals in demo mode and runs
 * 3 simulated events per signal through the real pipeline.
 */
import bcrypt from 'bcryptjs';
import { SIGNAL_TYPES } from '@omvrti/shared';
import { connectors } from '../connectors';
import { upsertConnected } from '../db/connections';
import { migrate } from '../db/migrate';
import { pool, query } from '../db/pool';
import { processJob } from '../ingestion/pipeline';
import { encrypt, randomToken, sha256 } from '../lib/crypto';

const EMAIL = 'demo@omvrti.dev';
const PASSWORD = 'password123';

try {
  await migrate();
  const hash = await bcrypt.hash(PASSWORD, 10);
  const { rows } = await query(
    `INSERT INTO users (email, full_name, password_hash, auth_provider_id) VALUES ($1, 'Demo User', $2, $3)
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash RETURNING id`,
    [EMAIL, hash, `local:${EMAIL}`],
  );
  const userId = rows[0].id as string;
  let stored = 0;
  for (const type of SIGNAL_TYPES) {
    const token = randomToken();
    const isDevice = type === 'siri' || type === 'android_voice';
    const conn = await upsertConnected({
      userId, type, isDemo: true,
      accessTokenEncrypted: isDevice ? encrypt(token) : null,
      metadata: { accountLabel: 'Demo mode (simulated data)', ...(isDevice ? { tokenHash: sha256(token) } : {}) },
    });
    const payloads = [1, 2, 3].map(() => connectors[type].sample());
    const r = await processJob({ kind: 'raw', connectionId: conn.id, userId, signalType: type, payloads }, `seed-${type}`);
    stored += r.stored;
  }
  console.log(`✅ Seeded ${EMAIL} / ${PASSWORD}: 8 demo connections, ${stored} captured signals`);
} catch (err) {
  console.error('❌ Seed failed:', err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
