/**
 * Siri + Android voice capture.
 *
 * iOS and Android do not let third-party servers read voice/assistant history, so capture
 * is user-initiated. An OS shortcut posts dictated text to POST /v1/capture/:type with
 * a per-user capture token (see routes/capture.ts). The raw payload is built server side.
 */
import { randomUUID } from 'node:crypto'; // sample() only; normalize() must stay pure
import type { SignalType } from '@omvrti/shared';
import { pick, toIso, truncate, type Connector } from './types';

export interface VoiceRaw {
  text: string;
  kind: 'note' | 'call_summary';
  occurredAt?: string;
  /** Client-supplied id, or one assigned by POST /v1/capture when receiving. Dedupe key. */
  clientId: string;
  device: 'siri' | 'android_voice';
  receivedAt: string;
  userAgent?: string;
}

function voiceConnector(type: 'siri' | 'android_voice'): Connector {
  return {
    type: type as SignalType,
    normalize(raw: VoiceRaw) {
      if (!raw?.text) return null;
      const label = raw.kind === 'call_summary' ? 'Call summary' : 'Voice note';
      return {
        externalEventId: raw.clientId ?? null,
        summaryText: truncate(`${label}: ${raw.text}`),
        occurredAt: toIso(raw.occurredAt ?? raw.receivedAt),
      };
    },
    sample(): VoiceRaw {
      const call = type === 'android_voice' && Math.random() < 0.5;
      return {
        text: call
          ? pick(['Call with Jordan: agreed on $12k budget, send proposal Monday.', 'Spoke to the landlord, repairs scheduled Tuesday.'])
          : pick(['Remind me to renew my passport', 'Idea: weekly digest email for power users', 'Pick up dry cleaning after work']),
        kind: call ? 'call_summary' : 'note',
        clientId: randomUUID(),
        device: type,
        receivedAt: new Date().toISOString(),
        userAgent: type === 'siri' ? 'Shortcuts/1 (iPhone)' : 'HTTPShortcuts/3 (Android)',
      };
    },
  };
}

export const siriConnector = voiceConnector('siri');
export const androidVoiceConnector = voiceConnector('android_voice');
