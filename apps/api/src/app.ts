/**
 * Builds the Fastify app without starting it (tests use app.inject()).
 *
 * Debugging conventions wired up here:
 *   • every request gets a short id → `x-request-id` response header + `reqId` in every log line
 *   • the client can send its own x-request-id to correlate end to end
 *   • every error response is { error: { code, message, requestId, details? } }
 *   • raw request bodies are kept (req.rawBody) for webhook signature checks
 */
import cors from '@fastify/cors';
import Fastify from 'fastify';
import { randomBytes } from 'node:crypto';
import { authRoutes } from './auth';
import { config } from './config';
import { checkDb } from './db/pool';
import { AppError } from './lib/errors';
import { logger } from './lib/logger';
import { captureRoutes } from './routes/capture';
import { connectionRoutes } from './routes/connections';
import { debugRoutes } from './routes/debug';
import { oauthRoutes } from './routes/oauth';
import { signalRoutes } from './routes/signals';
import { webhookRoutes } from './routes/webhooks';

const startedAt = Date.now();

export async function buildApp() {
  const app = Fastify({
    loggerInstance: logger,
    requestIdHeader: 'x-request-id',
    genReqId: () => randomBytes(4).toString('hex'),
    disableRequestLogging: true, // replaced by the single-line logger below
    // Malformed HTTP (e.g. an invisible character pasted into a header) is rejected by Node before
    // any route runs, so it would otherwise leave no trace. Log why (never the raw bytes: they can
    // contain tokens) and tell the client in plain words.
    clientErrorHandler: (error, socket) => {
      const err = error as unknown as NodeJS.ErrnoException & { reason?: string; rawPacket?: Buffer };
      // The client simply hung up: nothing malformed, nothing to answer.
      if (err.code === 'ECONNRESET') return void socket.destroy();
      // Header NAMES only (values can hold tokens), with hidden characters made visible as JSON escapes.
      const headerNames = err.rawPacket
        ?.toString('latin1').split('\r\n\r\n')[0].split('\r\n').slice(1)
        .map((line) => JSON.stringify(line.split(':')[0]));
      logger.warn({ code: err.code, reason: err.reason ?? err.message, remote: socket.remoteAddress, headerNames },'Malformed HTTP request rejected before routing (check pasted headers for hidden characters)');
      if (socket.writable) {
        // Name the offending header(s) so the user knows exactly what to fix (names are safe; values are not echoed).
        const bad = headerNames?.filter((n) => !/^"[!#$%&'*+.^_`|~0-9A-Za-z-]+"$/.test(n)) ?? [];
        const hint = bad.length ? ` Invalid header name(s): ${bad.join(', ')}: remove spaces or hidden characters from the header Key.` : ' Check headers for hidden spaces/line breaks.';
        const body = JSON.stringify({ error: { code: 'MALFORMED_REQUEST', message: `Malformed HTTP request (${err.code ?? 'parse error'}): ${err.reason ?? err.message}.${hint}`, requestId: 'none' } });
        socket.end(`HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
      } else socket.destroy();
    },
  });

  // Keep the raw body (needed for Slack HMAC) and parse JSON ourselves for clearer errors.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    (req as any).rawBody = body;
    if (!body) return done(null, {});
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new AppError(400, 'INVALID_JSON', 'Request body is not valid JSON'), undefined);
    }
  });
  // Graph validation (text/plain), Siri Shortcuts sending raw text, etc.
  app.addContentTypeParser('*', { parseAs: 'string' }, (req, body, done) => {
    (req as any).rawBody = body;
    done(null, body);
  });

  await app.register(cors, { origin: true, exposedHeaders: ['x-request-id'] });

  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id);
  });
  app.addHook('onResponse', async (req, reply) => {
    const ms = reply.elapsedTime.toFixed(0);
    const level = reply.statusCode >= 500 ? 'error' : reply.statusCode >= 400 ? 'warn' : 'info';
    req.log[level](`${req.method} ${req.url} → ${reply.statusCode} (${ms}ms)`);
  });

  app.setErrorHandler((err: any, req, reply) => {
    const isApp = err instanceof AppError;
    // Postgres errors carry a 5-char SQLSTATE (https://www.postgresql.org/docs/current/errcodes-appendix.html)
    const isPg = !isApp && typeof err.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) && err.severity;
    const status = isApp ? err.statusCode : isPg ? 500 : (err.statusCode ?? 500);
    const code = isApp ? err.code : isPg ? 'DATABASE_ERROR' : (err.code ?? (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST'));
    if (status >= 500) req.log.error({ err }, 'Unhandled error');
    else req.log.warn({ code, msg: err.message }, 'Request failed');
    reply.code(status).send({
      error: {
        code,
        // Show real messages in dev; hide internals of 500s in prod
        message: status >= 500 && config.isProd ? 'Internal server error' : err.message,
        requestId: req.id,
        details: isApp ? err.details : isPg && !config.isProd ? { pgCode: err.code, detail: err.detail, hint: err.hint } : undefined,
      },
    });
  });

  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({ error: { code: 'ROUTE_NOT_FOUND', message: `No route ${req.method} ${req.url}`, requestId: req.id } });
  });

  app.get('/health', async () => ({
    ok: true,
    db: await checkDb(),
    version: '0.1.0',
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
  }));
  app.get('/', async () => ({
    name: 'omvrti-api',
    docs: 'See README.md',
    debug: config.debugRoutes ? `${config.publicUrl}/debug` : 'disabled',
  }));

  await app.register(authRoutes);
  await app.register(connectionRoutes);
  await app.register(signalRoutes);
  await app.register(captureRoutes);
  await app.register(webhookRoutes);
  await app.register(oauthRoutes);
  if (config.debugRoutes) await app.register(debugRoutes);

  return app;
}
