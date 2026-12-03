/**
 * The single source of truth for the 8 signals. The API, the DB values and every UI
 * read from this catalog, so adding a signal starts here.
 */

export const CATEGORIES = ['messaging', 'email', 'voice', 'calendar'] as const;
export type Category = (typeof CATEGORIES)[number];

export const SIGNAL_TYPES = [
  'slack',
  'teams_msg',
  'outlook_mail',
  'apple_mail',
  'siri',
  'android_voice',
  'gcal',
  'outlook_cal',
] as const;
export type SignalType = (typeof SIGNAL_TYPES)[number];

/**
 * How a user connects a signal:
 * - oauth:       redirect to provider consent screen (Slack, Microsoft, Google)
 * - credentials: user types credentials in-app (Apple Mail IMAP app-specific password)
 * - device:      API issues a capture token used by an OS shortcut (Siri, Android)
 */
export type AuthKind = 'oauth' | 'credentials' | 'device';
export type Provider = 'slack' | 'microsoft' | 'google' | 'apple' | 'device';

export interface SignalDefinition {
  type: SignalType;
  label: string;
  category: Category;
  provider: Provider;
  authKind: AuthKind;
  icon: string;
  description: string;
}

export const SIGNALS: Record<SignalType, SignalDefinition> = {
  slack: {
    type: 'slack', label: 'Slack', category: 'messaging', provider: 'slack', authKind: 'oauth', icon: '💬',
    description: 'Channel and DM messages via the Slack Events API (webhooks).',
  },
  teams_msg: {
    type: 'teams_msg', label: 'Microsoft Teams', category: 'messaging', provider: 'microsoft', authKind: 'oauth', icon: '👥',
    description: 'Chat messages via Microsoft Graph change notifications.',
  },
  outlook_mail: {
    type: 'outlook_mail', label: 'Outlook Mail', category: 'email', provider: 'microsoft', authKind: 'oauth', icon: '📧',
    description: 'New mail via Microsoft Graph webhooks on /me/messages.',
  },
  apple_mail: {
    type: 'apple_mail', label: 'Apple Mail', category: 'email', provider: 'apple', authKind: 'credentials', icon: '✉️',
    description: 'iCloud or Gmail inbox via IMAP IDLE using an app-specific password.',
  },
  siri: {
    type: 'siri', label: 'Apple Siri', category: 'voice', provider: 'device', authKind: 'device', icon: '🎙️',
    description: '"Hey Siri, log note" → Shortcut posts the dictated text to the API.',
  },
  android_voice: {
    type: 'android_voice', label: 'Google Android', category: 'voice', provider: 'device', authKind: 'device', icon: '🤖',
    description: 'Assistant / share-target automation posts voice notes & call summaries.',
  },
  gcal: {
    type: 'gcal', label: 'Google Calendar', category: 'calendar', provider: 'google', authKind: 'oauth', icon: '📅',
    description: 'Event changes via Calendar push notifications + syncToken.',
  },
  outlook_cal: {
    type: 'outlook_cal', label: 'Outlook Calendar', category: 'calendar', provider: 'microsoft', authKind: 'oauth', icon: '🗓️',
    description: 'Event changes via Microsoft Graph webhooks on /me/events.',
  },
};

export const CATEGORY_LABELS: Record<Category, string> = {
  messaging: 'Messaging',
  email: 'Email',
  voice: 'Phone / Voice',
  calendar: 'Calendar',
};

export const signalsByCategory = (category: Category): SignalDefinition[] =>
  SIGNAL_TYPES.map((t) => SIGNALS[t]).filter((s) => s.category === category);

export const isSignalType = (v: unknown): v is SignalType =>
  typeof v === 'string' && (SIGNAL_TYPES as readonly string[]).includes(v);
