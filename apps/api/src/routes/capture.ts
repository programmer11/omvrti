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
  app.post('/v1/capture/:type', async (req, reply) => {
    const { type } = req.params as { type: string };
    if (type !== 'siri' && type !== 'android_voice') throw badRequest('Capture is only available for siri and android_voice');

    const auth = req.headers.authorization;
    if (!auth?.startsWith('Bearer ')) throw unauthorized('Missing capture token (Authorization: Bearer <token>)');
    const [conn] = await findByMetadata(type, { tokenHash: sha256(auth.slice(7).trim()) });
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
