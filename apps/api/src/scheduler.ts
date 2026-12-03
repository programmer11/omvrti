/**
 * Background maintenance: renew Graph/Google webhook subscriptions before they expire.
 * Graph chat subscriptions only last 60 min, so this runs every 10 min.
 * Trigger it by hand with POST /debug/renew.
 */
import { connectors } from './connectors';
import { clearError, listActive, markError } from './db/connections';
import { logger } from './lib/logger';
import { trace } from './lib/trace';

const RENEW_WINDOW_MS = 20 * 60_000;

export async function renewSubscriptions(force = false): Promise<number> {
  let renewed = 0;
  for (const conn of await listActive()) {
    const connector = connectors[conn.signal_type];
    if (!connector.renew) continue;
    // 'error' connections are always retried: a transient failure (renewal 5xx, webhook setup
    // during OAuth) must not stop capture forever.
    const exp = conn.metadata.subscriptionExpiresAt ? Date.parse(conn.metadata.subscriptionExpiresAt) : 0;
    if (!force && conn.status === 'connected' && exp - Date.now() > RENEW_WINDOW_MS) continue;
    const t = { userId: conn.user_id, connectionId: conn.id, signalType: conn.signal_type };
    try {
      await connector.renew(conn);
      renewed++;
      if (conn.status === 'error') await clearError(conn.id);
      await trace({ ...t, stage: 'connection', message: conn.status === 'error' ? 'Recovered: webhook subscription re-created' : 'Webhook subscription renewed' });
    } catch (err) {
      const msg = `Subscription renewal failed: ${(err as Error).message}`;
      await markError(conn.id, msg);
      await trace({ ...t, stage: 'failed', message: msg });
    }
  }
  return renewed;
}

export function startScheduler() {
  const run = () => renewSubscriptions().catch((err) => logger.error({ err }, 'renewSubscriptions crashed'));
  setTimeout(run, 5_000);
  return setInterval(run, 10 * 60_000);
}
