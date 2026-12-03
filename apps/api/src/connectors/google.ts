/**
 * Google Calendar: events.watch push channel + incremental sync via syncToken.
 *
 * Push notifications carry no event data. They only say "something changed". So:
 * webhook → enqueue {channel} → resolve() lists events with the stored syncToken →
 * returns changed events → normalize(). A 410 (token expired) triggers a fresh full sync.
 */
import { randomUUID } from 'node:crypto';
import { config } from '../config';
import { patchConnection, type ConnectionRow } from '../db/connections';
import { randomToken } from '../lib/crypto';
import { providerFetch } from '../lib/oauth';
import { logger } from '../lib/logger';
import { pick, rid, toIso, truncate, type Connector } from './types';

const CAL = 'https://www.googleapis.com/calendar/v3';

/** Page through events.list. Returns items and the final nextSyncToken. */
async function listEvents(conn: ConnectionRow, syncToken?: string) {
  const items: any[] = [];
  let pageToken: string | undefined;
  let nextSyncToken: string | undefined;
  do {
    const p = new URLSearchParams({ maxResults: '250', singleEvents: 'true' });
    if (syncToken) p.set('syncToken', syncToken);
    else p.set('timeMin', new Date(Date.now() - 7 * 86_400_000).toISOString()); // initial window
    if (pageToken) p.set('pageToken', pageToken);
    const page = await providerFetch<any>(conn, `${CAL}/calendars/primary/events?${p}`);
    items.push(...(page.items ?? []));
    pageToken = page.nextPageToken;
    nextSyncToken = page.nextSyncToken ?? nextSyncToken;
  } while (pageToken);
  return { items, nextSyncToken };
}

async function startChannel(conn: ConnectionRow) {
  if (!config.publicUrl.startsWith('https://')) {
    throw new Error(`Google push needs a public HTTPS PUBLIC_URL (currently ${config.publicUrl}). Use ngrok.`);
  }
  const clientState = randomToken(16);
  const ch = await providerFetch<{ id: string; resourceId: string; expiration: string }>(
    conn,
    `${CAL}/calendars/primary/events/watch`,
    {
      method: 'POST',
      body: JSON.stringify({ id: randomUUID(), type: 'web_hook', address: `${config.publicUrl}/webhooks/google`, token: clientState }),
    },
  );
  await patchConnection(conn.id, {
    webhookSubscriptionId: ch.id,
    metadata: { clientState, resourceId: ch.resourceId, subscriptionExpiresAt: new Date(Number(ch.expiration)).toISOString() },
  });
  logger.info({ channelId: ch.id }, 'Google Calendar watch channel created');
}

async function stopChannel(conn: ConnectionRow) {
  if (!conn.webhook_subscription_id || !conn.metadata.resourceId) return;
  try {
    await providerFetch(conn, `${CAL}/channels/stop`, {
      method: 'POST',
      body: JSON.stringify({ id: conn.webhook_subscription_id, resourceId: conn.metadata.resourceId }),
    });
  } catch (err) {
    logger.warn({ err }, 'Google channel stop failed (ignored)');
  }
}

export const gcalConnector: Connector = {
  type: 'gcal',

  normalize(e) {
    if (!e?.id) return null;
    const start = e.start?.dateTime ?? e.start?.date ?? '';
    const prefix = e.status === 'cancelled' ? 'Cancelled: ' : '';
    const where = e.location ? ` @ ${e.location}` : '';
    return {
      externalEventId: `${e.id}@${e.updated ?? ''}`,
      summaryText: truncate(`${prefix}${e.summary ?? '(no title)'}${start ? ` · ${start.slice(0, 16).replace('T', ' ')}` : ''}${where}`),
      occurredAt: toIso(e.updated ?? e.created),
    };
  },

  sample() {
    const start = new Date(Date.now() + 2 * 86_400_000);
    return {
      kind: 'calendar#event',
      id: rid(),
      status: 'confirmed',
      htmlLink: 'https://calendar.google.com/calendar/event?eid=demo',
      created: new Date().toISOString(),
      updated: new Date().toISOString(),
      summary: pick(['Dentist', 'Team lunch', 'Quarterly planning', 'Flight to SFO']),
      location: pick(['', 'Cafe Nero', 'HQ - Big Room']),
      organizer: { email: 'me@gmail.com', self: true },
      start: { dateTime: start.toISOString() },
      end: { dateTime: new Date(start.getTime() + 3_600_000).toISOString() },
    };
  },

  async onConnected(conn) {
    // Initial sync gets a syncToken. Events from the last 7 days are NOT ingested here,
    // only changes from now on (keeps the feed meaningful). Change this if you want backfill.
    const { nextSyncToken } = await listEvents(conn);
    await patchConnection(conn.id, { metadata: { syncToken: nextSyncToken } });
    conn.metadata.syncToken = nextSyncToken;
    await startChannel(conn);
  },

  onDisconnected: stopChannel,

  async renew(conn) {
    await stopChannel(conn);
    await startChannel(conn);
  },

  async resolve(conn) {
    try {
      const { items, nextSyncToken } = await listEvents(conn, conn.metadata.syncToken);
      await patchConnection(conn.id, { metadata: { syncToken: nextSyncToken } });
      return items;
    } catch (err) {
      if ((err as any).status === 410) {
        logger.warn({ connectionId: conn.id }, 'Google syncToken expired, doing a full re-sync');
        const { nextSyncToken } = await listEvents(conn);
        await patchConnection(conn.id, { metadata: { syncToken: nextSyncToken } });
        return [];
      }
      throw err;
    }
  },
};
