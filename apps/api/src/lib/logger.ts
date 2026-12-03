/**
 * One shared pino logger. In development it is pretty-printed, and each line carries
 * context such as reqId, jobId, signal and userId, so one webhook can be followed
 * end to end with a single grep.
 */
import pino from 'pino';
import { config } from '../config';

export const loggerOptions: pino.LoggerOptions = {
  level: config.LOG_LEVEL,
  redact: {
    paths: [
      'req.headers.authorization',
      '*.password',
      '*.appPassword',
      '*.access_token',
      '*.refresh_token',
      '*.accessToken',
      '*.refreshToken',
      '*.access_token_encrypted',
      '*.refresh_token_encrypted',
    ],
    censor: '[redacted]',
  },
  transport:
    config.isProd || config.isTest
      ? undefined
      : { target: 'pino-pretty', options: { colorize: true, singleLine: true, translateTime: 'HH:MM:ss.l', ignore: 'pid,hostname' } },
};

export const logger = pino(loggerOptions);
