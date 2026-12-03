/**
 * Slack: Events API push (message.channels, message.groups, message.im, message.mpim).
 * The webhook route (routes/webhooks.ts) verifies the HMAC signature and enqueues each
 * `event_callback` envelope as a raw payload, so there's no resolve() step.
 */
import { pick, rid, truncate, type Connector } from './types';

const IGNORED_SUBTYPES = new Set(['message_changed', 'message_deleted', 'bot_message', 'channel_join', 'channel_leave']);

export const slackConnector: Connector = {
  type: 'slack',

  normalize(envelope) {
    const e = envelope?.event;
    if (!e || e.type !== 'message') return null;
    if (e.subtype && IGNORED_SUBTYPES.has(e.subtype)) return null;
    const where = e.channel_type === 'im' ? 'DM' : e.channel_type === 'mpim' ? 'Group DM' : `#${e.channel}`;
    return {
      externalEventId: envelope.event_id ?? `${e.channel}:${e.ts}`,
      summaryText: truncate(`[${where}] <${e.user ?? 'unknown'}> ${e.text ?? ''}`.trim()),
      occurredAt: new Date(Number(e.ts) * 1000).toISOString(),
    };
  },

  sample() {
    const ts = (Date.now() / 1000).toFixed(6);
    const im = Math.random() < 0.4;
    return {
      token: 'demo',
      team_id: 'T0DEMO',
      api_app_id: 'A0DEMO',
      type: 'event_callback',
      event_id: rid('Ev'),
      event_time: Math.floor(Date.now() / 1000),
      authorizations: [{ team_id: 'T0DEMO', user_id: 'U0DEMO', is_bot: false }],
      event: {
        type: 'message',
        channel: im ? 'D0DEMO' : pick(['C0GENERAL', 'C0PRODUCT', 'C0SALES']),
        channel_type: im ? 'im' : 'channel',
        user: pick(['U0ALICE', 'U0BOB', 'U0CAROL']),
        text: pick([
          'Can we move the roadmap review to Thursday?',
          'Deployed v2.3 to staging, please smoke test 🚀',
          'Customer Acme asked about SSO pricing, can someone follow up?',
          'Notes from standup are in the doc.',
        ]),
        ts,
      },
    };
  },
};
