/**
 * Connect / disconnect signals, plus "send test event" (simulator) and the capture token.
 *
 * Connect decision tree:
 *   demo requested OR provider not configured → demo connection (simulator data only)
 *   oauth       → return authorizeUrl; /oauth/:provider/callback finishes the job
 *   credentials → verify IMAP login, store encrypted app password, start IDLE watcher
 *   device      → issue capture token for the Siri/Android shortcut
 */
import type { FastifyInstance } from 'fastify';
import { ConnectBody, SIGNALS, SignalTypeSchema, type ConnectResponse, type SignalType } from '@omvrti/shared';
import { authenticate } from '../auth';
import { config } from '../config';
import { connectors } from '../connectors';
import { DEFAULT_IMAP_PORT, imapHostFor, verifyImapCredentials } from '../connectors/appleMail';
import {
  getConnection,
  listConnectionDtos,
  markDisconnected,
  markError,
  toConnectionDto,
  upsertConnected,
} from '../db/connections';
import { enqueue } from '../ingestion';
import { decrypt, encrypt, randomToken, sha256 } from '../lib/crypto';
import { AppError, badRequest, parse } from '../lib/errors';
import { buildAuthorizeUrl, type OAuthProvider } from '../lib/oauth';
import { trace } from '../lib/trace';

const typeParam = (params: unknown): SignalType => parse(SignalTypeSchema, (params as { type: string }).type);

export const captureEndpoint = (type: SignalType) => `${config.publicUrl}/v1/capture/${type}`;

/**
 * Before (re)connecting over a live connection, delete its webhook subscription / stop its
 * IMAP watcher. Otherwise the old ones are orphaned: they keep running or POSTing
 * notifications that can no longer be matched.
 */
export async function teardownExisting(userId: string, type: SignalType, log?: { warn: (o: object, m: string) => void }) {
  const existing = await getConnection(userId, type);
  if (!existing || existing.status === 'disconnected' || existing.is_demo) return;
  try {
    await connectors[type].onDisconnected?.(existing);
  } catch (err) {
    log?.warn({ err }, 'teardown of previous connection failed (continuing)');
  }
}

export async function connectionRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);

  app.get('/v1/connections', async (req) => ({
    connections: await listConnectionDtos(req.user!.id),
    providers: config.providers,
  }));

  app.post('/v1/connections/:type/connect', async (req): Promise<ConnectResponse> => {
    const type = typeParam(req.params);
    const body = parse(ConnectBody, req.body ?? {});
    const def = SIGNALS[type];
    const userId = req.user!.id;
    const providerReady = config.providers[def.provider];
    const t = { userId, signalType: type, requestId: req.id };
    // OAuth tears down in the callback (after the user confirms); Apple Mail after the new login verifies
    if (body.demo || !providerReady || def.authKind === 'device') await teardownExisting(userId, type, req.log);

    // ---- Demo mode -----------------------------------------------------------------
    if (body.demo || !providerReady) {
      const isDevice = def.authKind === 'device';
      const token = isDevice ? randomToken() : undefined;
      const conn = await upsertConnected({
        userId, type, isDemo: true,
        accessTokenEncrypted: token ? encrypt(token) : null,
        metadata: { accountLabel: 'Demo mode (simulated data)', ...(token ? { tokenHash: sha256(token) } : {}) },
      });
      await trace({ ...t, connectionId: conn.id, stage: 'connection', message: `Connected in DEMO mode${providerReady ? '' : ` (${def.provider} credentials not configured)`}` });
      return { mode: 'connected', connection: toConnectionDto(type, conn), captureToken: token };
    }

    // ---- OAuth --------------------------------------------------------------------
    if (def.authKind === 'oauth') {
      const authorizeUrl = buildAuthorizeUrl(def.provider as OAuthProvider, type, userId);
      await trace({ ...t, stage: 'connection', message: `OAuth started → ${new URL(authorizeUrl).host}` });
      return { mode: 'oauth', authorizeUrl };
    }

    // ---- Apple Mail credentials ---------------------------------------------------
    if (def.authKind === 'credentials') {
      const c = body.credentials;
      if (!c) throw badRequest('Apple Mail needs credentials: { email, appPassword } (or pass demo: true)');
      const host = c.host ?? imapHostFor(c.email); // gmail.com → imap.gmail.com, otherwise iCloud
      const pass = c.appPassword.replace(/\s+/g, ''); // Google shows app passwords as 'abcd efgh ijkl mnop'
      const port = c.port ?? DEFAULT_IMAP_PORT;
      try {
        await verifyImapCredentials({ host, port, user: c.email, pass });
      } catch (err) {
        throw new AppError(400, 'IMAP_LOGIN_FAILED', (err as Error).message);
      }
      await teardownExisting(userId, type, req.log);
      const conn = await upsertConnected({
        userId, type, isDemo: false,
        accessTokenEncrypted: encrypt(pass),
        metadata: { accountId: c.email, accountLabel: c.email, imapHost: host, imapPort: port },
      });
      await trace({ ...t, connectionId: conn.id, stage: 'connection', message: `Apple Mail connected (${c.email})` });
      connectors.apple_mail.onConnected!(conn).catch((err) => markError(conn.id, (err as Error).message));
      return { mode: 'connected', connection: toConnectionDto(type, conn) };
    }

    // ---- Device capture token (Siri / Android) -----------------------------------------
    const token = randomToken();
    const conn = await upsertConnected({
      userId, type, isDemo: false,
      accessTokenEncrypted: encrypt(token),
      metadata: { tokenHash: sha256(token), accountLabel: def.label },
    });
    await trace({ ...t, connectionId: conn.id, stage: 'connection', message: 'Capture token issued' });
    return { mode: 'connected', connection: toConnectionDto(type, conn), captureToken: token };
  });

  app.post('/v1/connections/:type/disconnect', async (req) => {
    const type = typeParam(req.params);
    const conn = await getConnection(req.user!.id, type);
    if (!conn || conn.status === 'disconnected') return { connection: toConnectionDto(type, conn) };
    if (!conn.is_demo) {
      try {
        await connectors[type].onDisconnected?.(conn);
      } catch (err) {
        req.log.warn({ err }, 'onDisconnected failed; disconnecting anyway');
      }
    }
    const updated = await markDisconnected(conn.id);
    await trace({ userId: req.user!.id, connectionId: conn.id, signalType: type, requestId: req.id, stage: 'connection', message: 'Disconnected' });
    return { connection: toConnectionDto(type, updated) };
  });

  /** Simulator: push a realistic sample payload through the real pipeline. */
  app.post('/v1/connections/:type/test-event', async (req) => {
    const type = typeParam(req.params);
    const conn = await getConnection(req.user!.id, type);
    if (!conn || conn.status === 'disconnected') throw badRequest(`Connect ${SIGNALS[type].label} first`);
    const jobId = await enqueue({
      kind: 'raw', connectionId: conn.id, userId: req.user!.id, signalType: type,
      payloads: [connectors[type].sample()], requestId: req.id,
    });
    return { queued: true, jobId };
  });

  /** Show the Siri/Android capture token again (so the shortcut can be set up later). */
  app.get('/v1/connections/:type/capture-token', async (req) => {
    const type = typeParam(req.params);
    if (SIGNALS[type].authKind !== 'device') throw badRequest('Capture tokens only exist for siri and android_voice');
    const conn = await getConnection(req.user!.id, type);
    if (!conn?.access_token_encrypted || conn.status === 'disconnected') throw badRequest(`Connect ${SIGNALS[type].label} first`);
    return { captureToken: decrypt(conn.access_token_encrypted), endpoint: captureEndpoint(type) };
  });
}
