/**
 * Microsoft Graph connectors: Teams chat messages, Outlook mail, Outlook calendar.
 *
 * Flow: onConnected() creates a Graph subscription → Graph POSTs change notifications to
 * /webhooks/microsoft → the route validates clientState and enqueues {resource} → resolve()
 * GETs the full resource with the user's token → normalize().
 */
import type { SignalType } from '@omvrti/shared';
import { config } from '../config';
import { patchConnection, type ConnectionRow } from '../db/connections';
import { randomToken } from '../lib/crypto';
import { providerFetch } from '../lib/oauth';
import { logger } from '../lib/logger';
import { pick, rid, stripHtml, toIso, truncate, type Connector } from './types';

const GRAPH = 'https://graph.microsoft.com/v1.0';

interface SubscriptionSpec {
  resource: string;
  changeType: string;
  /** Graph max lifetimes: chat messages 60 min, mail/events ~7 days. Stay under them. */
  lifetimeMinutes: number;
}

const SPECS: Record<'teams_msg' | 'outlook_mail' | 'outlook_cal', SubscriptionSpec> = {
  teams_msg: { resource: '/me/chats/getAllMessages', changeType: 'created', lifetimeMinutes: 55 },
  outlook_mail: { resource: "/me/mailFolders('Inbox')/messages", changeType: 'created', lifetimeMinutes: 2 * 24 * 60 },
  outlook_cal: { resource: '/me/events', changeType: 'created,updated', lifetimeMinutes: 2 * 24 * 60 },
};

const expiresIn = (min: number) => new Date(Date.now() + min * 60_000).toISOString();

function assertPublicUrl() {
  if (!config.publicUrl.startsWith('https://')) {
    throw new Error(
      `Graph webhooks need a public HTTPS PUBLIC_URL (currently ${config.publicUrl}). Run "ngrok http ${config.PORT}" and set PUBLIC_URL.`,
    );
  }
}

function graphConnector(type: keyof typeof SPECS, normalize: Connector['normalize'], sample: () => unknown): Connector {
  const spec = SPECS[type];

  async function createSubscription(conn: ConnectionRow) {
    assertPublicUrl();
    const clientState = randomToken(16);
    const sub = await providerFetch<{ id: string; expirationDateTime: string }>(conn, `${GRAPH}/subscriptions`, {
      method: 'POST',
      body: JSON.stringify({
        changeType: spec.changeType,
        notificationUrl: `${config.publicUrl}/webhooks/microsoft`,
        resource: spec.resource,
        expirationDateTime: expiresIn(spec.lifetimeMinutes),
        clientState,
      }),
    });
    await patchConnection(conn.id, {
      webhookSubscriptionId: sub.id,
      metadata: { clientState, subscriptionExpiresAt: sub.expirationDateTime },
    });
    logger.info({ signal: type, subscriptionId: sub.id, expires: sub.expirationDateTime }, 'Graph subscription created');
  }

  return {
    type,
    normalize,
    sample,

    onConnected: createSubscription,

    async onDisconnected(conn) {
      if (!conn.webhook_subscription_id) return;
      try {
        await providerFetch(conn, `${GRAPH}/subscriptions/${conn.webhook_subscription_id}`, { method: 'DELETE' });
      } catch (err) {
        logger.warn({ err, signal: type }, 'Graph subscription delete failed (ignored)');
      }
    },

    async renew(conn) {
      if (!conn.webhook_subscription_id) return createSubscription(conn);
      try {
        const sub = await providerFetch<{ expirationDateTime: string }>(
          conn,
          `${GRAPH}/subscriptions/${conn.webhook_subscription_id}`,
          { method: 'PATCH', body: JSON.stringify({ expirationDateTime: expiresIn(spec.lifetimeMinutes) }) },
        );
        await patchConnection(conn.id, { metadata: { subscriptionExpiresAt: sub.expirationDateTime } });
      } catch (err) {
        if ((err as any).status === 404) return createSubscription(conn); // expired already; recreate
        throw err;
      }
    },

    async resolve(conn, data: { resource: string }) {
      const item = await providerFetch(conn, `${GRAPH}/${data.resource.replace(/^\//, '')}`);
      return [item];
    },
  };
}

// ---- Teams chat message ---------------------------------------------------------
export const teamsConnector = graphConnector(
  'teams_msg',
  (m) => {
    if (!m?.id || m.messageType !== 'message') return null;
    const from = m.from?.user?.displayName ?? m.from?.application?.displayName ?? 'unknown';
    const text = m.body?.contentType === 'html' ? stripHtml(m.body.content ?? '') : (m.body?.content ?? '');
    return { externalEventId: m.id, summaryText: truncate(`${from}: ${text}`), occurredAt: toIso(m.createdDateTime) };
  },
  () => ({
    id: rid(),
    messageType: 'message',
    chatId: '19:demo-chat@unq.gbl.spaces',
    createdDateTime: new Date().toISOString(),
    from: { user: { id: rid(), displayName: pick(['Priya Shah', 'Marcus Lee', 'Elena Rossi']) } },
    body: {
      contentType: 'html',
      content: pick([
        '<p>Can you review the <b>Q3 deck</b> before 3pm?</p>',
        '<p>Joining the call in 2 min</p>',
        '<p>The vendor contract is signed ✅</p>',
      ]),
    },
  }),
);

// ---- Outlook mail ---------------------------------------------------------------
export const outlookMailConnector = graphConnector(
  'outlook_mail',
  (m) => {
    if (!m?.id) return null;
    const from = m.from?.emailAddress?.name ?? m.from?.emailAddress?.address ?? 'unknown sender';
    return {
      externalEventId: m.internetMessageId ?? m.id,
      summaryText: truncate(`${from}: ${m.subject ?? '(no subject)'}${m.bodyPreview ? ` · ${m.bodyPreview}` : ''}`),
      occurredAt: toIso(m.receivedDateTime),
    };
  },
  () => {
    const subject = pick(['Invoice #4821 overdue', 'Offsite agenda', 'Re: Partnership proposal', 'Your weekly report']);
    return {
      id: rid('AAMk'),
      internetMessageId: `<${rid()}@outlook.com>`,
      subject,
      bodyPreview: 'Hi team, please see the details below and let me know your thoughts by Friday.',
      receivedDateTime: new Date().toISOString(),
      from: { emailAddress: { name: pick(['Dana Kim', 'Finance Ops', 'Raj Patel']), address: 'sender@contoso.com' } },
      toRecipients: [{ emailAddress: { address: 'me@contoso.com' } }],
      hasAttachments: false,
    };
  },
);

// ---- Outlook calendar -----------------------------------------------------------
export const outlookCalConnector = graphConnector(
  'outlook_cal',
  (e) => {
    if (!e?.id) return null;
    const when = e.start?.dateTime ? `${e.start.dateTime.slice(0, 16).replace('T', ' ')} ${e.start.timeZone ?? ''}`.trim() : '';
    const where = e.location?.displayName ? ` @ ${e.location.displayName}` : '';
    const prefix = e.isCancelled ? 'Cancelled: ' : '';
    return {
      // id + change time: each edit of an event is captured as its own signal
      externalEventId: `${e.id}@${e.lastModifiedDateTime ?? ''}`,
      summaryText: truncate(`${prefix}${e.subject ?? '(no title)'}${when ? ` · ${when}` : ''}${where}`),
      occurredAt: toIso(e.lastModifiedDateTime ?? e.createdDateTime),
    };
  },
  () => {
    const start = new Date(Date.now() + 86_400_000);
    return {
      id: rid('AAMkEv'),
      subject: pick(['1:1 with manager', 'Design review', 'Customer onboarding call']),
      start: { dateTime: start.toISOString().replace('Z', ''), timeZone: 'UTC' },
      end: { dateTime: new Date(start.getTime() + 1_800_000).toISOString().replace('Z', ''), timeZone: 'UTC' },
      location: { displayName: pick(['Teams Meeting', 'Room 4B', '']) },
      organizer: { emailAddress: { name: 'Alex Morgan', address: 'alex@contoso.com' } },
      isCancelled: false,
      createdDateTime: new Date().toISOString(),
      lastModifiedDateTime: new Date().toISOString(),
    };
  },
);

export const MICROSOFT_TYPES: SignalType[] = ['teams_msg', 'outlook_mail', 'outlook_cal'];
