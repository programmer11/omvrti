/** Registry: signal type → connector. TypeScript errors if a signal is missing. */
import type { SignalType } from '@omvrti/shared';
import { appleMailConnector } from './appleMail';
import { gcalConnector } from './google';
import { outlookCalConnector, outlookMailConnector, teamsConnector } from './microsoft';
import { slackConnector } from './slack';
import type { Connector } from './types';
import { androidVoiceConnector, siriConnector } from './voice';

export const connectors: Record<SignalType, Connector> = {
  slack: slackConnector,
  teams_msg: teamsConnector,
  outlook_mail: outlookMailConnector,
  apple_mail: appleMailConnector,
  siri: siriConnector,
  android_voice: androidVoiceConnector,
  gcal: gcalConnector,
  outlook_cal: outlookCalConnector,
};

export type { Connector, NormalizedSignal } from './types';
