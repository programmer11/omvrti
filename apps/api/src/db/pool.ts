import pg from 'pg';
import { config } from '../config';
import { logger } from '../lib/logger';

// Return TIMESTAMPTZ as ISO strings rather than Date objects, so values in JSON responses
// and logs look exactly like what is stored.
pg.types.setTypeParser(1184, (v) => new Date(v).toISOString());

export const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 });

pool.on('error', (err) => logger.error({ err }, 'Postgres pool error'));

/**
 * Thin query helper. With LOG_LEVEL=trace every SQL statement is logged with its duration,
 * which is the quickest way to see what the API is actually doing.
 */
export async function query<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) {
  const started = Date.now();
  try {
    const res = await pool.query<T>(text, params);
    logger.trace({ sql: text.replace(/\s+/g, ' ').trim(), params, rows: res.rowCount, ms: Date.now() - started }, 'sql');
    return res;
  } catch (err) {
    logger.error({ err, sql: text.replace(/\s+/g, ' ').trim(), params }, 'SQL error');
    throw err;
  }
}

export async function checkDb(): Promise<string> {
  try {
    await pool.query('SELECT 1');
    return 'ok';
  } catch (err) {
    return `error: ${(err as Error).message}`;
  }
}
