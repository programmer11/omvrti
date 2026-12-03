/**
 * Generic OAuth2 authorization-code flow for Slack, Microsoft and Google.
 * Each provider is plain data (URLs and scopes). The flow logic is shared.
 */
import jwt from 'jsonwebtoken';
import type { SignalType } from '@omvrti/shared';
import { config } from '../config';
import { patchConnection, type ConnectionMetadata, type ConnectionRow } from '../db/connections';
import { decrypt, encrypt } from './crypto';
import { AppError } from './errors';
import { logger } from './logger';

export type OAuthProvider = 'slack' | 'microsoft' | 'google';

export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
  metadata: ConnectionMetadata;
}

const msBase = () => `https://login.microsoftonline.com/${config.MICROSOFT_TENANT}/oauth2/v2.0`;

const SCOPES: Partial<Record<SignalType, string[]>> = {
  slack: ['channels:history', 'groups:history', 'im:history', 'mpim:history'],
  teams_msg: ['offline_access', 'User.Read', 'Chat.Read'],
  outlook_mail: ['offline_access', 'User.Read', 'Mail.Read'],
  outlook_cal: ['offline_access', 'User.Read', 'Calendars.Read'],
  gcal: ['openid', 'email', 'https://www.googleapis.com/auth/calendar.readonly'],
};

export const redirectUri = (p: OAuthProvider) => `${config.publicUrl}/oauth/${p}/callback`;

// ---- state: signed, short-lived, ties the callback to the user + signal ----------
interface OAuthState {
  uid: string;
  sig: SignalType;
}
export const signState = (s: OAuthState) => jwt.sign(s, config.JWT_SECRET, { expiresIn: '10m' });
export function verifyState(state: string): OAuthState {
  try {
    return jwt.verify(state, config.JWT_SECRET) as OAuthState;
  } catch (err) {
    throw new AppError(400, 'OAUTH_STATE_INVALID', `OAuth state invalid or expired (${(err as Error).message}). Start Connect again.`);
  }
}

export function buildAuthorizeUrl(provider: OAuthProvider, type: SignalType, userId: string): string {
  const state = signState({ uid: userId, sig: type });
  const scopes = SCOPES[type] ?? [];
  let base: string;
  const p = new URLSearchParams({ redirect_uri: redirectUri(provider), state });
  if (provider === 'slack') {
    base = 'https://slack.com/oauth/v2/authorize';
    p.set('client_id', config.SLACK_CLIENT_ID!);
    p.set('user_scope', scopes.join(','));
  } else if (provider === 'microsoft') {
    base = `${msBase()}/authorize`;
    p.set('client_id', config.MICROSOFT_CLIENT_ID!);
    p.set('response_type', 'code');
    p.set('response_mode', 'query');
    p.set('scope', scopes.join(' '));
  } else {
    base = 'https://accounts.google.com/o/oauth2/v2/auth';
    p.set('client_id', config.GOOGLE_CLIENT_ID!);
    p.set('response_type', 'code');
    p.set('scope', scopes.join(' '));
    p.set('access_type', 'offline');
    p.set('prompt', 'consent'); // always return a refresh_token
    p.set('include_granted_scopes', 'true');
  }
  return `${base}?${p.toString()}`;
}

async function postForm(url: string, form: Record<string, string>): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || json.ok === false || json.error) {
    const msg = json.error_description ?? json.error ?? `HTTP ${res.status}`;
    throw new AppError(502, 'OAUTH_TOKEN_EXCHANGE_FAILED', `Token request to ${new URL(url).host} failed: ${msg}`, json);
  }
  return json;
}

const expiry = (sec?: number) => (sec ? new Date(Date.now() + sec * 1000).toISOString() : undefined);

/** Exchange an authorization code for tokens and identify the account. */
export async function exchangeCode(provider: OAuthProvider, code: string): Promise<TokenSet> {
  const redirect_uri = redirectUri(provider);
  if (provider === 'slack') {
    const j = await postForm('https://slack.com/api/oauth.v2.access', {
      client_id: config.SLACK_CLIENT_ID!, client_secret: config.SLACK_CLIENT_SECRET!, code, redirect_uri,
    });
    return {
      accessToken: j.authed_user.access_token,
      refreshToken: j.authed_user.refresh_token,
      expiresAt: expiry(j.authed_user.expires_in),
      metadata: { accountId: j.authed_user.id, teamId: j.team?.id, accountLabel: `${j.team?.name ?? 'Slack'} · ${j.authed_user.id}` },
    };
  }
  if (provider === 'microsoft') {
    const j = await postForm(`${msBase()}/token`, {
      client_id: config.MICROSOFT_CLIENT_ID!, client_secret: config.MICROSOFT_CLIENT_SECRET!, code, redirect_uri,
      grant_type: 'authorization_code',
    });
    const me: any = await fetch('https://graph.microsoft.com/v1.0/me', { headers: { Authorization: `Bearer ${j.access_token}` } })
      .then((r) => r.json())
      .catch(() => ({}));
    return {
      accessToken: j.access_token,
      refreshToken: j.refresh_token,
      expiresAt: expiry(j.expires_in),
      metadata: { accountId: me.id, accountLabel: me.mail ?? me.userPrincipalName ?? 'Microsoft account' },
    };
  }
  const j = await postForm('https://oauth2.googleapis.com/token', {
    client_id: config.GOOGLE_CLIENT_ID!, client_secret: config.GOOGLE_CLIENT_SECRET!, code, redirect_uri,
    grant_type: 'authorization_code',
  });
  // Google's consent screen shows each permission as a checkbox; users can untick the calendar one.
  // Catch that here with a clear message instead of a confusing 403 later in the webhook setup.
  const granted = String(j.scope ?? '').split(' ');
  const missing = SCOPES.gcal!.filter((s) => s.startsWith('https://') && !granted.includes(s));
  if (missing.length) {
    throw new Error(`Google sign-in worked, but calendar access was not granted (missing: ${missing.join(', ')}). Connect again and tick "See and download any calendar you can access" on Google's consent screen.`);
  }
  let email: string | undefined;
  if (j.id_token) {
    const decoded = jwt.decode(j.id_token) as { email?: string } | null; // from Google over TLS; no need to verify here
    email = decoded?.email;
  }
  return {
    accessToken: j.access_token,
    refreshToken: j.refresh_token,
    expiresAt: expiry(j.expires_in),
    metadata: { accountId: email, accountLabel: email ?? 'Google account' },
  };
}

const PROVIDER_OF: Partial<Record<SignalType, OAuthProvider>> = {
  slack: 'slack', teams_msg: 'microsoft', outlook_mail: 'microsoft', outlook_cal: 'microsoft', gcal: 'google',
};

/**
 * Return a non-expired access token, refreshing it (and saving the new one) if it
 * expires within 2 minutes. Every provider API call goes through this.
 */
export async function getAccessToken(conn: ConnectionRow): Promise<string> {
  if (!conn.access_token_encrypted) throw new Error(`No access token stored for ${conn.signal_type}`);
  const exp = conn.metadata.tokenExpiresAt ? Date.parse(conn.metadata.tokenExpiresAt) : Infinity;
  if (exp - Date.now() > 120_000) return decrypt(conn.access_token_encrypted);

  const provider = PROVIDER_OF[conn.signal_type];
  if (!provider || !conn.refresh_token_encrypted) return decrypt(conn.access_token_encrypted);

  logger.info({ signal: conn.signal_type, connectionId: conn.id }, 'Refreshing access token');
  const refresh_token = decrypt(conn.refresh_token_encrypted);
  let j: any;
  if (provider === 'microsoft') {
    j = await postForm(`${msBase()}/token`, {
      client_id: config.MICROSOFT_CLIENT_ID!, client_secret: config.MICROSOFT_CLIENT_SECRET!,
      grant_type: 'refresh_token', refresh_token, scope: (SCOPES[conn.signal_type] ?? []).join(' '),
    });
  } else if (provider === 'google') {
    j = await postForm('https://oauth2.googleapis.com/token', {
      client_id: config.GOOGLE_CLIENT_ID!, client_secret: config.GOOGLE_CLIENT_SECRET!,
      grant_type: 'refresh_token', refresh_token,
    });
  } else {
    j = await postForm('https://slack.com/api/oauth.v2.access', {
      client_id: config.SLACK_CLIENT_ID!, client_secret: config.SLACK_CLIENT_SECRET!,
      grant_type: 'refresh_token', refresh_token,
    });
  }
  const tokenExpiresAt = expiry(j.expires_in);
  await patchConnection(conn.id, {
    accessTokenEncrypted: encrypt(j.access_token),
    refreshTokenEncrypted: j.refresh_token ? encrypt(j.refresh_token) : undefined,
    metadata: { tokenExpiresAt },
  });
  conn.metadata.tokenExpiresAt = tokenExpiresAt;
  return j.access_token;
}

/** fetch() wrapper for provider REST APIs: bearer auth, JSON, readable errors. */
export async function providerFetch<T = any>(conn: ConnectionRow, url: string, init: RequestInit = {}): Promise<T> {
  const token = await getAccessToken(conn);
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!res.ok) {
    const err = new AppError(502, 'PROVIDER_API_ERROR', `${init.method ?? 'GET'} ${url} → ${res.status}: ${text.slice(0, 300)}`);
    (err as any).status = res.status;
    throw err;
  }
  return (text ? JSON.parse(text) : undefined) as T;
}
