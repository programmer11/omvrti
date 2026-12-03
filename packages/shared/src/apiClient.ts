/**
 * Typed HTTP client for the Omvrti API. It uses only `fetch`, so it runs in React Native,
 * browsers (a future Teams tab) and Node (tests and scripts).
 *
 * Debugging: every request is recorded in an in-memory ring buffer (`client.requestLog`)
 * with method, path, status, duration, server requestId and error. The mobile app's
 * Debug tab renders it, and the requestId matches the `reqId` in the API logs.
 */
import type {
  ApiErrorBody,
  AuthResponse,
  ConnectBody,
  ConnectResponse,
  Connection,
  FeedQuery,
  FeedResponse,
  LoginBody,
  RegisterBody,
  User,
} from './schemas';
import type { SignalType } from './signals';

export interface RequestLogEntry {
  id: number;
  at: string;
  method: string;
  path: string;
  status: number | 'NETWORK_ERROR';
  durationMs: number;
  requestId?: string;
  error?: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public requestId?: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
  /** One-line, user-presentable message that still carries debug info. */
  toDisplayString(): string {
    return `${this.message} [${this.code}${this.requestId ? ` · req ${this.requestId}` : ''}]`;
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  getToken?: () => string | null | undefined;
  /** Called whenever a request finishes (success or failure). */
  onLog?: (entry: RequestLogEntry) => void;
  /** Called on 401 so the app can drop the session. */
  onUnauthorized?: () => void;
  logSize?: number;
}

export function createApiClient(opts: ApiClientOptions) {
  const logSize = opts.logSize ?? 50;
  const requestLog: RequestLogEntry[] = [];
  let seq = 0;

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const started = Date.now();
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const token = opts.getToken?.();
    if (token) headers.Authorization = `Bearer ${token}`;

    const record = (e: Omit<RequestLogEntry, 'id' | 'at' | 'method' | 'path' | 'durationMs'>) => {
      const entry: RequestLogEntry = {
        id: ++seq,
        at: new Date(started).toISOString(),
        method,
        path,
        durationMs: Date.now() - started,
        ...e,
      };
      requestLog.unshift(entry);
      if (requestLog.length > logSize) requestLog.pop();
      opts.onLog?.(entry);
    };

    let res: Response;
    try {
      res = await fetch(`${opts.baseUrl.replace(/\/$/, '')}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      const msg = `Cannot reach API at ${opts.baseUrl} (${(err as Error).message}). Is it running?`;
      record({ status: 'NETWORK_ERROR', error: msg });
      throw new ApiError(0, 'NETWORK_ERROR', msg);
    }

    const requestId = res.headers.get('x-request-id') ?? undefined;
    const text = await res.text();
    let json: unknown = undefined;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      /* non-JSON response; handled below */
    }

    if (!res.ok) {
      const errBody = (json as ApiErrorBody | undefined)?.error;
      const apiErr = new ApiError(
        res.status,
        errBody?.code ?? `HTTP_${res.status}`,
        errBody?.message ?? (text.slice(0, 200) || res.statusText),
        errBody?.requestId ?? requestId,
        errBody?.details,
      );
      record({ status: res.status, requestId: apiErr.requestId, error: `${apiErr.code}: ${apiErr.message}` });
      if (res.status === 401) opts.onUnauthorized?.();
      throw apiErr;
    }

    record({ status: res.status, requestId });
    return json as T;
  }

  const qs = (q: Record<string, unknown>) => {
    const p = Object.entries(q)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
    return p.length ? `?${p.join('&')}` : '';
  };

  return {
    requestLog,
    baseUrl: opts.baseUrl,

    health: () => request<{ ok: boolean; db: string; version: string; uptimeSec: number }>('GET', '/health'),

    register: (body: RegisterBody) => request<AuthResponse>('POST', '/v1/auth/register', body),
    login: (body: LoginBody) => request<AuthResponse>('POST', '/v1/auth/login', body),
    me: () => request<{ user: User }>('GET', '/v1/auth/me'),

    listConnections: () => request<{ connections: Connection[]; providers: Record<string, boolean> }>('GET', '/v1/connections'),
    connect: (type: SignalType, body: ConnectBody = {}) =>
      request<ConnectResponse>('POST', `/v1/connections/${type}/connect`, body),
    disconnect: (type: SignalType) => request<{ connection: Connection }>('POST', `/v1/connections/${type}/disconnect`),
    sendTestEvent: (type: SignalType) =>
      request<{ queued: boolean; jobId: string }>('POST', `/v1/connections/${type}/test-event`),
    getCaptureToken: (type: 'siri' | 'android_voice') =>
      request<{ captureToken: string; endpoint: string }>('GET', `/v1/connections/${type}/capture-token`),

    feed: (q: FeedQuery = {}) => request<FeedResponse>('GET', `/v1/signals${qs(q as Record<string, unknown>)}`),
    stats: () => request<{ bySource: Record<string, number>; total: number }>('GET', '/v1/signals/stats'),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
