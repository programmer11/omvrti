/**
 * Apple Mail (iCloud): IMAP IDLE using an app-specific password.
 *
 * One long-lived ImapFlow connection per connected user (fine at 100 users). When the
 * INBOX "exists" count grows, the new messages are fetched and enqueued as raw payloads.
 * Watchers start on connect and again on API boot (see startAllAppleMailWatchers).
 */
import { ImapFlow } from 'imapflow';
import { getConnectionById, listActive, markError, type ConnectionRow } from '../db/connections';
import { decrypt } from '../lib/crypto';
import { logger } from '../lib/logger';
import { trace } from '../lib/trace';
import { pick, rid, toIso, truncate, type Connector } from './types';

export const DEFAULT_IMAP_HOST = 'imap.mail.me.com';
export const DEFAULT_IMAP_PORT = 993;

/** IMAP server for well-known mail domains (accounts people read in Apple Mail). Defaults to iCloud. */
const IMAP_HOSTS_BY_DOMAIN: Record<string, string> = {
  'gmail.com': 'imap.gmail.com',
  'googlemail.com': 'imap.gmail.com',
  'icloud.com': DEFAULT_IMAP_HOST,
  'me.com': DEFAULT_IMAP_HOST,
  'mac.com': DEFAULT_IMAP_HOST,
};
export function imapHostFor(email: string): string {
  const domain = email.split('@').pop()?.toLowerCase() ?? '';
  return IMAP_HOSTS_BY_DOMAIN[domain] ?? DEFAULT_IMAP_HOST;
}

const watchers = new Map<string, ImapFlow>();
/** Clients we closed on purpose (disconnect / reconnect): their 'close' must NOT trigger a reconnect. */
const intentionallyClosed = new WeakSet<ImapFlow>();

export interface ImapCredentials {
  host: string;
  port: number;
  user: string;
  pass: string;
}

const newClient = (c: ImapCredentials) => {
  const client = new ImapFlow({ host: c.host, port: c.port, secure: true, auth: { user: c.user, pass: c.pass }, logger: false });
  // An ImapFlow 'error' with no listener is an unhandled EventEmitter error and kills the whole API
  // (seen: a socket timeout ~1 min after a failed login). Always attach one; watchers add their own too.
  client.on('error', (err: Error) => logger.warn({ host: c.host, err: err.message }, 'IMAP client error'));
  return client;
};

/** Used at connect time so bad credentials fail immediately with a clear message. */
export async function verifyImapCredentials(c: ImapCredentials): Promise<void> {
  const client = newClient(c);
  try {
    await client.connect();
    await client.logout();
  } catch (err) {
    client.close(); // don't leave a half-open socket behind after a failed login
    const e = err as any;
    throw new Error(`IMAP login to ${c.host}:${c.port} failed: ${e.responseText ?? e.message}`);
  }
}

/** Crude plain-text snippet from a partial RFC822 source (headers stripped). */
function snippetFrom(source?: Buffer): string {
  if (!source) return '';
  const text = source.toString('utf8');
  const body = text.split(/\r?\n\r?\n/).slice(1).join('\n');
  return body.replace(/<[^>]+>/g, ' ').replace(/=\r?\n/g, '').replace(/\s+/g, ' ').trim().slice(0, 300);
}

export async function startAppleMailWatcher(conn: ConnectionRow): Promise<void> {
  if (conn.is_demo || watchers.has(conn.id) || !conn.access_token_encrypted) return;
  // Lazy import avoids a circular import at module load (ingestion → connectors → ingestion).
  const { enqueue } = await import('../ingestion');

  const creds: ImapCredentials = {
    host: conn.metadata.imapHost ?? DEFAULT_IMAP_HOST,
    port: conn.metadata.imapPort ?? DEFAULT_IMAP_PORT,
    user: conn.metadata.accountId!,
    pass: decrypt(conn.access_token_encrypted),
  };
  const client = newClient(creds);
  const log = logger.child({ signal: 'apple_mail', connectionId: conn.id });
  watchers.set(conn.id, client);

  client.on('exists', async (data: { count: number; prevCount: number }) => {
    if (data.count <= data.prevCount) return;
    try {
      const payloads: unknown[] = [];
      for await (const msg of client.fetch(`${data.prevCount + 1}:${data.count}`, {
        uid: true,
        envelope: true,
        internalDate: true,
        source: { start: 0, maxLength: 4096 },
      })) {
        payloads.push({
          uid: msg.uid,
          mailbox: 'INBOX',
          messageId: msg.envelope?.messageId,
          envelope: {
            subject: msg.envelope?.subject,
            from: msg.envelope?.from,
            to: msg.envelope?.to,
            date: msg.envelope?.date,
          },
          internalDate: msg.internalDate,
          snippet: snippetFrom(msg.source),
        });
      }
      log.debug({ count: payloads.length }, 'IMAP new messages');
      if (payloads.length) await enqueue({ kind: 'raw', connectionId: conn.id, userId: conn.user_id, signalType: 'apple_mail', payloads });
    } catch (err) {
      log.error({ err }, 'IMAP fetch failed');
    }
  });

  client.on('error', (err: Error) => log.warn({ err }, 'IMAP connection error'));
  client.on('close', async () => {
    if (watchers.get(conn.id) === client) watchers.delete(conn.id);
    if (intentionallyClosed.has(client)) return; // stopped by us; don't resurrect
    const fresh = await getConnectionById(conn.id).catch(() => null);
    if (fresh && fresh.status !== 'disconnected' && !fresh.is_demo && !watchers.has(conn.id)) {
      log.info('IMAP connection closed, reconnecting in 30s');
      setTimeout(() => startAppleMailWatcher(fresh).catch((e) => log.error({ err: e }, 'IMAP reconnect failed')), 30_000);
    }
  });

  try {
    await client.connect();
    await client.mailboxOpen('INBOX'); // ImapFlow IDLEs automatically while a mailbox is open
    log.info({ host: creds.host }, 'IMAP IDLE watcher started');
    await trace({ stage: 'connection', message: 'IMAP IDLE watcher started', userId: conn.user_id, connectionId: conn.id, signalType: 'apple_mail' });
  } catch (err) {
    intentionallyClosed.add(client); // failed start: report it, don't loop-reconnect
    if (watchers.get(conn.id) === client) watchers.delete(conn.id);
    const msg = `IMAP watcher failed: ${(err as any).responseText ?? (err as Error).message}`;
    await markError(conn.id, msg);
    log.error({ err }, msg);
  }
}

export async function stopAppleMailWatcher(connectionId: string) {
  const client = watchers.get(connectionId);
  watchers.delete(connectionId);
  if (!client) return;
  intentionallyClosed.add(client);
  await client.logout().catch(() => client.close());
}

export async function startAllAppleMailWatchers() {
  const conns = await listActive('apple_mail');
  for (const c of conns) startAppleMailWatcher(c).catch((err) => logger.error({ err }, 'IMAP watcher start failed'));
  return conns.length;
}

export const appleMailWatcherCount = () => watchers.size;

export const appleMailConnector: Connector = {
  type: 'apple_mail',

  normalize(m) {
    if (!m) return null;
    const from = m.envelope?.from?.[0];
    const sender = from?.name || from?.address || 'unknown sender';
    return {
      externalEventId: m.messageId ?? (m.uid ? `uid:${m.uid}` : null),
      summaryText: truncate(`${sender}: ${m.envelope?.subject ?? '(no subject)'}${m.snippet ? ` · ${m.snippet}` : ''}`),
      occurredAt: toIso(m.envelope?.date ?? m.internalDate),
    };
  },

  sample() {
    return {
      uid: Math.floor(Math.random() * 1e6),
      mailbox: 'INBOX',
      messageId: `<${rid()}@icloud.com>`,
      envelope: {
        subject: pick(['Your Apple receipt', 'Dinner Saturday?', 'Flight confirmation ABC123', 'Photos from the trip']),
        from: [{ name: pick(['Mom', 'Apple', 'United Airlines', 'Sam']), address: 'someone@icloud.com' }],
        to: [{ address: 'me@icloud.com' }],
        date: new Date().toISOString(),
      },
      internalDate: new Date().toISOString(),
      snippet: 'Hey! Just wanted to check in about the plans for this weekend…',
    };
  },

  async onConnected(conn) {
    await stopAppleMailWatcher(conn.id); // reconnect with new credentials replaces the old watcher
    await startAppleMailWatcher(conn);
  },
  async onDisconnected(conn) {
    await stopAppleMailWatcher(conn.id);
  },
};
