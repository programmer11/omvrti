/**
 * POST /v1/capture/:type   (type = siri | android_voice)
 * Authorization: Bearer <capture token>     Body: { text, kind?, occurredAt?, clientId? }
 *
 * Called by an iOS Shortcut ("Dictate Text" → "Get Contents of URL") or an Android
 * automation. Uses a per-signal capture token, not the user's JWT, so a leaked shortcut
 * can only add voice notes.
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { VoiceCaptureBody } from '@omvrti/shared';
import type { VoiceRaw } from '../connectors/voice';
import { findByMetadata } from '../db/connections';
import { enqueue } from '../ingestion';
import { sha256 } from '../lib/crypto';
import { AppError, badRequest, parse, unauthorized } from '../lib/errors';
import { trace } from '../lib/trace';

export async function captureRoutes(app: FastifyInstance) {
  // Opening the capture URL in a browser sends GET. Answer with a clear "reachable" message
  // instead of a confusing 404, so users can tell network problems from Shortcut setup problems.
  app.get('/v1/capture/:type', async (req) => {
    const { type } = req.params as { type: string };
    return {
      ok: true,
      reachable: true,
      message: `This server is reachable. The ${type} capture endpoint only accepts POST: send it from your Shortcut/automation with header "Authorization: Bearer <capture token>" and JSON body {"text": "..."}.`,
    };
  });

  app.post('/v1/capture/:type', async (req, reply) => {
    const { type } = req.params as { type: string };
    if (type !== 'siri' && type !== 'android_voice') throw badRequest('Capture is only available for siri and android_voice');

    // Token from the Authorization header, or from a "token" field in the JSON body. The body
    // option exists because typing a header name on a phone (iOS Shortcuts) easily picks up hidden
    // characters, which makes the whole request malformed. Never accepted in the URL (URLs get logged).
    const auth = req.headers.authorization;
    const bodyToken = req.body && typeof req.body === 'object' ? (req.body as { token?: unknown }).token : undefined;
    const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : typeof bodyToken === 'string' ? bodyToken.trim() : '';
    if (!token) throw unauthorized('Missing capture token: send header "Authorization: Bearer <token>" or a "token" field in the JSON body');
    const [conn] = await findByMetadata(type, { tokenHash: sha256(token) });
    if (!conn) {
      await trace({ signalType: type, requestId: req.id, stage: 'rejected', message: 'Capture with unknown/revoked token' });
      throw new AppError(401, 'INVALID_CAPTURE_TOKEN', 'Capture token is invalid or the signal was disconnected');
    }

    const body = parse(VoiceCaptureBody, typeof req.body === 'string' ? { text: req.body } : req.body);
    const raw: VoiceRaw = {
      text: body.text,
      kind: body.kind ?? 'note',
      occurredAt: body.occurredAt,
      clientId: body.clientId ?? randomUUID(), // fixed here so queue retries can't double-insert
      device: type,
      receivedAt: new Date().toISOString(),
      userAgent: req.headers['user-agent'],
    };
    await trace({ userId: conn.user_id, connectionId: conn.id, signalType: type, requestId: req.id, stage: 'received', message: 'Voice capture received' });
    const jobId = await enqueue({ kind: 'raw', connectionId: conn.id, userId: conn.user_id, signalType: type, payloads: [raw], requestId: req.id });
    reply.code(202);
    return { accepted: true, jobId };
  });
}
