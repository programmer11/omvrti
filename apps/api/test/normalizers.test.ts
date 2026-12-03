/**
 * Pure unit tests: every connector's normalize() against its own sample() fixture plus
 * edge cases. These need no database. If a provider changes its payload shape, start here.
 */
import { describe, expect, it } from 'vitest';
import { SIGNAL_TYPES } from '@omvrti/shared';
import { connectors } from '../src/connectors';

describe('every connector normalizes its own sample', () => {
  for (const type of SIGNAL_TYPES) {
    it(type, () => {
      const n = connectors[type].normalize(connectors[type].sample());
      expect(n).not.toBeNull();
      expect(n!.summaryText.length).toBeGreaterThan(3);
      expect(n!.summaryText.length).toBeLessThanOrEqual(280);
      expect(n!.externalEventId).toBeTruthy();
      expect(Number.isNaN(Date.parse(n!.occurredAt))).toBe(false);
    });
    it(`${type}: samples get unique ids (simulator never dedupes itself)`, () => {
      const a = connectors[type].normalize(connectors[type].sample())!;
      const b = connectors[type].normalize(connectors[type].sample())!;
      expect(a.externalEventId).not.toEqual(b.externalEventId);
    });
  }
});

describe('slack', () => {
  it('skips edits, bots and non-message events', () => {
    const s = connectors.slack.sample() as any;
    expect(connectors.slack.normalize({ ...s, event: { ...s.event, subtype: 'message_changed' } })).toBeNull();
    expect(connectors.slack.normalize({ ...s, event: { ...s.event, subtype: 'bot_message' } })).toBeNull();
    expect(connectors.slack.normalize({ ...s, event: { type: 'reaction_added' } })).toBeNull();
  });
  it('labels DMs and converts ts to ISO', () => {
    const n = connectors.slack.normalize({ event_id: 'Ev1', event: { type: 'message', channel_type: 'im', channel: 'D1', user: 'U1', text: 'hi', ts: '1700000000.000100' } })!;
    expect(n.summaryText).toBe('[DM] <U1> hi');
    expect(n.occurredAt).toBe('2023-11-14T22:13:20.000Z');
  });
});

describe('microsoft', () => {
  it('strips HTML from Teams messages and ignores system messages', () => {
    const n = connectors.teams_msg.normalize({ id: '1', messageType: 'message', createdDateTime: '2026-01-01T00:00:00Z', from: { user: { displayName: 'A' } }, body: { contentType: 'html', content: '<p>Hello &amp; <b>bye</b></p>' } })!;
    expect(n.summaryText).toBe('A: Hello & bye');
    expect(connectors.teams_msg.normalize({ id: '2', messageType: 'systemEventMessage' })).toBeNull();
  });
  it('captures each calendar edit separately', () => {
    const base = { id: 'E1', subject: 'Sync', lastModifiedDateTime: '2026-01-01T00:00:00Z' };
    const a = connectors.outlook_cal.normalize(base)!;
    const b = connectors.outlook_cal.normalize({ ...base, lastModifiedDateTime: '2026-01-02T00:00:00Z' })!;
    expect(a.externalEventId).not.toEqual(b.externalEventId);
  });
});

describe('google calendar', () => {
  it('marks cancelled events', () => {
    const n = connectors.gcal.normalize({ id: 'x', status: 'cancelled', summary: 'Lunch', updated: '2026-01-01T00:00:00Z' })!;
    expect(n.summaryText.startsWith('Cancelled: Lunch')).toBe(true);
  });
});

describe('voice', () => {
  it('uses clientId for idempotency and labels call summaries', () => {
    const n = connectors.android_voice.normalize({ text: 'Agreed on price', kind: 'call_summary', clientId: 'abc', device: 'android_voice', receivedAt: '2026-01-01T00:00:00Z' })!;
    expect(n.externalEventId).toBe('abc');
    expect(n.summaryText).toBe('Call summary: Agreed on price');
  });
  it('rejects empty text', () => {
    expect(connectors.siri.normalize({ text: '' })).toBeNull();
  });
});

describe('apple_mail IMAP host selection', () => {
  it('routes Gmail to imap.gmail.com and everything else to iCloud', async () => {
    const { imapHostFor } = await import('../src/connectors/appleMail');
    expect(imapHostFor('someone@gmail.com')).toBe('imap.gmail.com');
    expect(imapHostFor('Someone@GoogleMail.com')).toBe('imap.gmail.com');
    expect(imapHostFor('someone@icloud.com')).toBe('imap.mail.me.com');
    expect(imapHostFor('someone@example.org')).toBe('imap.mail.me.com');
  });
});
