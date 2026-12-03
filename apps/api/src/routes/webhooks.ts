/**
 * Provider webhooks. Each handler: verify authenticity → find the connection → enqueue →
 * answer quickly (providers retry or disable slow endpoints). Rejections are traced, so
 * misconfigured signing secrets show up in /debug instead of failing silently.
 */
import { createHmac } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from '../config';
import { findByMetadata, findBySubscriptionId } from '../db/connections';
import { enqueue } from '../ingestion';
import { safeEqual } from '../lib/crypto';
import { trace } from '../lib/trace';

const rawBody = (req: FastifyRequest) => (req as any).rawBody as string | undefined;

/** https://api.slack.com/authentication/verifying-requests-from-slack */
export function verifySlackSignature(req: FastifyRequest): string | null {
  const ts = req.headers['x-slack-request-timestamp'] as string | undefined;
  const sig = req.headers['x-slack-signature'] as string | undefined;
  if (!config.SLACK_SIGNING_SECRET) return 'SLACK_SIGNING_SECRET not configured';
  if (!ts || !sig) return 'missing x-slack-signature / timestamp headers';
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return 'timestamp older than 5 minutes (replay?)';
  const expected = `v0=${createHmac('sha256', config.SLACK_SIGNING_SECRET).update(`v0:${ts}:${rawBody(req) ?? ''}`).digest('hex')}`;
  return safeEqual(expected, sig) ? null : 'signature mismatch (check SLACK_SIGNING_SECRET)';
}

export async function webhookRoutes(app: FastifyInstance) {
  // ---- Slack Events API ---------------------------------------------------------
  app.post('/webhooks/slack', async (req, reply) => {
    const problem = verifySlackSignature(req);
    if (problem) {
      await trace({ signalType: 'slack', requestId: req.id, stage: 'rejected', message: `Slack webhook rejected: ${problem}` });
      return reply.code(401).send({ error: { code: 'WEBHOOK_REJECTED', message: problem, requestId: req.id } });
    }
    const body = req.body as any;
    if (body.type === 'url_verification') return { challenge: body.challenge };
    if (body.type !== 'event_callback') return { ok: true };

    const userIds: string[] = (body.authorizations ?? []).map((a: any) => a.user_id).filter(Boolean);
    let matched = 0;
    for (const uid of userIds) {
      for (const conn of await findByMetadata('slack', { teamId: body.team_id, accountId: uid })) {
        matched++;
        await enqueue({ kind: 'raw', connectionId: conn.id, userId: conn.user_id, signalType: 'slack', payloads: [body], requestId: req.id });
      }
    }
    if (!matched) {
      await trace({ signalType: 'slack', requestId: req.id, stage: 'ignored', message: `No connection for team ${body.team_id} users ${userIds.join(',')}` });
    }
    return { ok: true };
  });

  // ---- Microsoft Graph change notifications ------------------------------------------
  app.post('/webhooks/microsoft', async (req, reply) => {
    // Subscription validation handshake: echo validationToken as text/plain within 10s
    const { validationToken } = req.query as { validationToken?: string };
    if (validationToken) {
      req.log.info('Graph subscription validation handshake');
      return reply.type('text/plain').send(validationToken);
    }
    const notifications: any[] = (req.body as any)?.value ?? [];
    for (const n of notifications) {
      const conn = await findBySubscriptionId(n.subscriptionId);
      if (!conn) {
        await trace({ requestId: req.id, stage: 'ignored', message: `Unknown Graph subscription ${n.subscriptionId}` });
        continue;
      }
      const t = { userId: conn.user_id, connectionId: conn.id, signalType: conn.signal_type, requestId: req.id };
      if (!conn.metadata.clientState || n.clientState !== conn.metadata.clientState) {
        await trace({ ...t, stage: 'rejected', message: 'Graph notification clientState mismatch' });
        continue;
      }
      if (n.lifecycleEvent) {
        await trace({ ...t, stage: 'connection', message: `Graph lifecycle event: ${n.lifecycleEvent}` });
        continue;
      }
      await trace({ ...t, stage: 'received', message: `Graph ${n.changeType} ${n.resource}` });
      await enqueue({ kind: 'notification', connectionId: conn.id, userId: conn.user_id, signalType: conn.signal_type, data: { resource: n.resource }, requestId: req.id });
    }
    return reply.code(202).send();
  });

  // ---- Google Calendar push ----------------------------------------------------------
  app.post('/webhooks/google', async (req, reply) => {
    const channelId = req.headers['x-goog-channel-id'] as string | undefined;
    const token = req.headers['x-goog-channel-token'] as string | undefined;
    const state = req.headers['x-goog-resource-state'] as string | undefined;
    const conn = channelId ? await findBySubscriptionId(channelId) : null;
    if (!conn) {
      await trace({ signalType: 'gcal', requestId: req.id, stage: 'ignored', message: `Unknown Google channel ${channelId}` });
      return reply.code(200).send();
    }
    const t = { userId: conn.user_id, connectionId: conn.id, signalType: 'gcal', requestId: req.id };
    if (!token || token !== conn.metadata.clientState) {
      await trace({ ...t, stage: 'rejected', message: 'Google channel token mismatch' });
      return reply.code(200).send();
    }
    if (state === 'sync') {
      await trace({ ...t, stage: 'connection', message: 'Google channel sync handshake' });
      return reply.code(200).send();
    }
    await trace({ ...t, stage: 'received', message: `Google push (${state})` });
    await enqueue({ kind: 'notification', connectionId: conn.id, userId: conn.user_id, signalType: 'gcal', data: { channelId, state }, requestId: req.id });
    return reply.code(200).send();
  });
}
