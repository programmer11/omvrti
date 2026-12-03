import type { SignalType } from '@omvrti/shared';
import type { ConnectionRow } from '../db/connections';

/** The unified shape every raw payload is mapped to (→ captured_signals). */
export interface NormalizedSignal {
  externalEventId: string | null;
  summaryText: string;
  occurredAt: string; // ISO
}

/**
 * One connector per signal. To debug a connector, start with `normalize`: it is a pure
 * function covered by test/normalizers.test.ts using the same `sample()` fixtures the
 * simulator sends.
 */
export interface Connector {
  type: SignalType;

  /** Map one raw provider payload to the unified shape. Return null to skip it (e.g. bot messages). */
  normalize(raw: any): NormalizedSignal | null;

  /** A realistic raw payload (new ids each call), used by the simulator and tests. */
  sample(): unknown;

  /** For notification-style providers (Graph/Google): fetch the full payload(s) a webhook pointed at. */
  resolve?(conn: ConnectionRow, data: any): Promise<unknown[]>;

  /** Called after a real (non-demo) connect: create webhook subscriptions, start watchers, etc. */
  onConnected?(conn: ConnectionRow): Promise<void>;

  /** Called before disconnecting: delete subscriptions, stop watchers. Must not throw on "already gone". */
  onDisconnected?(conn: ConnectionRow): Promise<void>;

  /** Renew an expiring webhook subscription (run periodically by the scheduler). */
  renew?(conn: ConnectionRow): Promise<void>;
}

// ---- small helpers shared by connectors ------------------------------------------
export const truncate = (s: string, n = 280) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export const stripHtml = (html: string) =>
  html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();

export const rid = (prefix = '') => `${prefix}${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;

export const pick = <T>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)]!;

export const toIso = (v: string | number | Date | undefined | null): string => {
  const d = v === undefined || v === null ? new Date() : new Date(v);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
};
