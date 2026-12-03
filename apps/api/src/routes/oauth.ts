/**
 * OAuth redirect target + explicit confirmation step.
 *
 *   GET  /oauth/:provider/callback?code&state   exchange code → hold tokens in memory → confirm page
 *   POST /oauth/confirm                          user clicks Confirm → store tokens, set up webhooks
 *
 * Why the confirm step: the state JWT says *which Omvrti user* started the flow, but the
 * browser finishing it may belong to someone else. Example: an attacker sends a victim
 * their own authorize link, and the victim's mailbox gets linked to the attacker's
 * account (OAuth login CSRF). The confirm page names both accounts ("Link Microsoft
 * account X to Omvrti account Y?") so a victim sees a stranger's email and cancels.
 * Pending links are single-use and expire after 10 minutes. They are held in memory, so
 * an API restart means the user simply clicks Connect again.
 *
 * Errors render a page with the exact message plus the request id.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { SIGNALS, type SignalType } from '@omvrti/shared';
import { config } from '../config';
import { connectors } from '../connectors';
import { getConnectionById, markError, upsertConnected } from '../db/connections';
import { query } from '../db/pool';
import { encrypt, encryptOrNull, randomToken } from '../lib/crypto';
import { exchangeCode, verifyState, type OAuthProvider, type TokenSet } from '../lib/oauth';
import { trace } from '../lib/trace';
import { teardownExisting } from './connections';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(reply: FastifyReply, ok: boolean, title: string, body: string, icon = ok ? '✅' : '⚠️') {
  reply.type('text/html').code(ok ? 200 : 400);
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<body style="font-family:system-ui;max-width:520px;margin:15vh auto;padding:0 16px;text-align:center">
<div style="font-size:48px">${icon}</div><h2>${esc(title)}</h2><div>${body}</div>
<p><a href="${esc(config.APP_URL)}">Back to Omvrti</a></p></body>`;
}

interface PendingLink {
  userId: string;
  userEmail: string;
  type: SignalType;
  tokens: TokenSet;
  expiresAt: number;
}
const pending = new Map<string, PendingLink>();
const PENDING_TTL_MS = 10 * 60_000;

function takePending(id: string): PendingLink | null {
  const now = Date.now();
  for (const [k, v] of pending) if (v.expiresAt < now) pending.delete(k); // prune expired
  const p = pending.get(id) ?? null;
  pending.delete(id); // single use
  return p;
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
      const { rows } = await query<{ email: string }>('SELECT email FROM users WHERE id = $1', [state.uid]);
      if (!rows[0]) return page(reply, false, 'Account not found', `The Omvrti account that started this no longer exists. <small>req ${req.id}</small>`);

      const pendingId = randomToken();
      pending.set(pendingId, { userId: state.uid, userEmail: rows[0].email, type: state.sig, tokens, expiresAt: Date.now() + PENDING_TTL_MS });
      await trace({ ...t, stage: 'connection', message: `OAuth code exchanged for ${tokens.metadata.accountLabel}; awaiting confirmation` });

      return page(
        reply,
        true,
        `Link ${label}?`,
        `<p>Link ${esc(label)} account <b>${esc(tokens.metadata.accountLabel ?? 'unknown')}</b><br>to Omvrti account <b>${esc(rows[0].email)}</b>?</p>
<p style="color:#b45309;font-size:14px">Only confirm if <b>${esc(rows[0].email)}</b> is your Omvrti account.</p>
<form method="post" action="/oauth/confirm" style="display:flex;gap:8px;justify-content:center">
  <input type="hidden" name="pending" value="${esc(pendingId)}">
  <button name="action" value="confirm" style="padding:10px 18px;font-size:16px">Confirm</button>
  <button name="action" value="cancel" style="padding:10px 18px;font-size:16px">Cancel</button>
</form>`,
        '🔗',
      );
    } catch (err) {
      req.log.error({ err }, 'OAuth callback failed');
      await trace({ ...t, stage: 'failed', message: `OAuth failed: ${(err as Error).message}` });
      return page(reply, false, `${label} connection failed`, `${esc((err as Error).message)}<br><small>req ${req.id}</small>`);
    }
  });

  app.post('/oauth/confirm', async (req, reply) => {
    // HTML form post: body arrives as an application/x-www-form-urlencoded string
    const form = new URLSearchParams(typeof req.body === 'string' ? req.body : '');
    const p = takePending(form.get('pending') ?? '');
    if (!p) return page(reply, false, 'Link expired', `This confirmation was already used or expired. Click Connect in the app again. <small>req ${req.id}</small>`);

    const label = SIGNALS[p.type].label;
    const t = { userId: p.userId, signalType: p.type, requestId: req.id };
    if (form.get('action') !== 'confirm') {
      await trace({ ...t, stage: 'connection', message: 'User cancelled OAuth link at confirmation' });
      return page(reply, true, 'Cancelled', 'Nothing was linked.', '✋');
    }

    await teardownExisting(p.userId, p.type, req.log);
    const conn = await upsertConnected({
      userId: p.userId,
      type: p.type,
      isDemo: false,
      accessTokenEncrypted: encrypt(p.tokens.accessToken),
      refreshTokenEncrypted: encryptOrNull(p.tokens.refreshToken),
      metadata: { ...p.tokens.metadata, tokenExpiresAt: p.tokens.expiresAt },
    });
    await trace({ ...t, connectionId: conn.id, stage: 'connection', message: `OAuth confirmed for ${p.tokens.metadata.accountLabel}` });

    try {
      await connectors[p.type].onConnected?.(conn);
      const fresh = await getConnectionById(conn.id);
      await trace({ ...t, connectionId: conn.id, stage: 'connection', message: 'Webhook subscription ready', detail: { subscription: fresh?.webhook_subscription_id } });
    } catch (err) {
      const msg = `Connected, but webhook setup failed: ${(err as Error).message}`;
      await markError(conn.id, msg);
      await trace({ ...t, connectionId: conn.id, stage: 'failed', message: msg });
      return page(reply, false, `${label}: action needed`, `${esc(msg)}<br>The API retries this every 10 minutes. <small>req ${req.id}</small>`);
    }
    return page(reply, true, `${label} connected`, `Linked <b>${esc(p.tokens.metadata.accountLabel ?? '')}</b> to <b>${esc(p.userEmail)}</b>. You can close this tab.`);
  });
}
