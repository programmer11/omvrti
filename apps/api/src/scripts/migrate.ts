/** npm run db:migrate          apply pending migrations
 *  npm run db:reset            DROP everything and re-apply (dev only!) */
import { config } from '../config';
import { migrate, resetDatabase } from '../db/migrate';
import { pool } from '../db/pool';

const reset = process.argv.includes('--reset');
try {
  if (reset) {
    if (config.isProd) throw new Error('Refusing to reset a production database');
    await resetDatabase();
    console.log(`🗑  Dropped all tables in ${config.DATABASE_URL}`);
  }
  await migrate((m) => console.log(`✅ ${m}`));
  console.log('Database is up to date.');
} catch (err) {
  console.error('❌', (err as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
