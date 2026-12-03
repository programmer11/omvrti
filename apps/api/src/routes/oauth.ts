/**
 * OAuth redirect target: GET /oauth/:provider/callback?code&state
 * Exchanges the code, stores encrypted tokens, sets up webhooks (onConnected), then shows
 * a small HTML page. On failure the page shows the exact error plus the request id.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { SIGNALS } from '@omvrti/shared';
import { config } from '../config';
import { connectors } from '../connectors';
import { getConnectionById, markError, upsertConnected } from '../db/connections';
import { encrypt, encryptOrNull } from '../lib/crypto';
import { exchangeCode, verifyState, type OAuthProvider } from '../lib/oauth';
import { trace } from '../lib/trace';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(reply: FastifyReply, ok: boolean, title: string, body: string) {
  reply.type('text/html').code(ok ? 200 : 400);
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<body style="font-family:system-ui;max-width:520px;margin:15vh auto;padding:0 16px;text-align:center">
<div style="font-size:48px">${ok ? '✅' : '⚠️'}</div><h2>${esc(title)}</h2><p>${body}</p>
<p><a href="${esc(config.APP_URL)}">Back to Omvrti</a></p></body>`;
}

export async function oauthRoutes(app: FastifyInstance) {
  app.get('/oauth/:provider/callback', async (req, reply) => {
    const { provider } = req.params as { provider: OAuthProvider };
    const q = req.query as { code?: string; state?: string; error?: string; error_description?: string };

    if (q.error) {
      return page(reply, false, 'Connection cancelled', esc(`${q.error}: ${q.error_description ?? ''}`) + `<br><small>req ${req.id}</small>`);
    }
    if (!q.code || !q.state) return page(reply, false, 'Missing code/state', `Provider redirect was incomplete. <small>req ${req.id}</small>`);

    let state;
    try {
      state = verifyState(q.state);
    } catch (err) {
      return page(reply, false, 'Link expired', esc((err as Error).message));
    }
    const label = SIGNALS[state.sig].label;
    const t = { userId: state.uid, signalType: state.sig, requestId: req.id };

    try {
      const tokens = await exchangeCode(provider, q.code);
      const conn = await upsertConnected({
        userId: state.uid,
        type: state.sig,
        isDemo: false,
        accessTokenEncrypted: encrypt(tokens.accessToken),
        refreshTokenEncrypted: encryptOrNull(tokens.refreshToken),
        metadata: { ...tokens.metadata, tokenExpiresAt: tokens.expiresAt },
      });
      await trace({ ...t, connectionId: conn.id, stage: 'connection', message: `OAuth complete for ${tokens.metadata.accountLabel}` });

      try {
        await connectors[state.sig].onConnected?.(conn);
        const fresh = await getConnectionById(conn.id);
        await trace({ ...t, connectionId: conn.id, stage: 'connection', message: 'Webhook subscription ready', detail: { subscription: fresh?.webhook_subscription_id } });
      } catch (err) {
        const msg = `Connected, but webhook setup failed: ${(err as Error).message}`;
        await markError(conn.id, msg);
        await trace({ ...t, connectionId: conn.id, stage: 'failed', message: msg });
        return page(reply, false, `${label}: action needed`, `${esc(msg)}<br><small>req ${req.id}</small>`);
      }
      return page(reply, true, `${label} connected`, `Signed in as <b>${esc(tokens.metadata.accountLabel ?? '')}</b>. You can close this tab.`);
    } catch (err) {
      req.log.error({ err }, 'OAuth callback failed');
      await trace({ ...t, stage: 'failed', message: `OAuth failed: ${(err as Error).message}` });
      return page(reply, false, `${label} connection failed`, `${esc((err as Error).message)}<br><small>req ${req.id}</small>`);
    }
  });
}
