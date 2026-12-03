/**
 * Request/response contracts. The API validates requests with these schemas and the
 * clients use the inferred types, so a contract change shows up as a compile error on both sides.
 */
import { z } from 'zod';
import { CATEGORIES, SIGNAL_TYPES } from './signals';

export const SignalTypeSchema = z.enum(SIGNAL_TYPES);
export const CategorySchema = z.enum(CATEGORIES);

// ---- Auth -------------------------------------------------------------------
export const RegisterBody = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  fullName: z.string().trim().min(1).max(255).optional(),
});
export type RegisterBody = z.infer<typeof RegisterBody>;

export const LoginBody = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1),
});
export type LoginBody = z.infer<typeof LoginBody>;

export const User = z.object({
  id: z.string().uuid(),
  email: z.string(),
  fullName: z.string().nullable(),
  createdAt: z.string(),
});
export type User = z.infer<typeof User>;

export interface AuthResponse {
  token: string;
  user: User;
}

// ---- Connections --------------------------------------------------------------
export const CONNECTION_STATUSES = ['connected', 'disconnected', 'error'] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

export interface Connection {
  signalType: z.infer<typeof SignalTypeSchema>;
  status: ConnectionStatus;
  /** true when connected without real provider credentials (simulator data only) */
  demo: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  connectedAt: string | null;
  /** Non-secret, display-safe details (e.g. account email, capture endpoint) */
  details: Record<string, string>;
}

export const ConnectBody = z.object({
  /** Force demo mode even if real provider credentials are configured */
  demo: z.boolean().optional(),
  /** Apple Mail only */
  credentials: z
    .object({
      email: z.string().trim().email(),
      appPassword: z.string().min(1),
      host: z.string().optional(),
      port: z.number().int().optional(),
    })
    .optional(),
});
export type ConnectBody = z.infer<typeof ConnectBody>;

export type ConnectResponse =
  | { mode: 'oauth'; authorizeUrl: string }
  | { mode: 'connected'; connection: Connection; captureToken?: string };

// ---- Captured signals ------------------------------------------------------------
export interface CapturedSignal {
  id: string;
  category: z.infer<typeof CategorySchema>;
  source: z.infer<typeof SignalTypeSchema>;
  externalEventId: string | null;
  summaryText: string;
  rawPayload: unknown;
  occurredAt: string;
  capturedAt: string;
}

export const FeedQuery = z.object({
  category: CategorySchema.optional(),
  source: SignalTypeSchema.optional(),
  q: z.string().trim().min(1).optional(),
  /** Pagination cursor = (occurred_at, id) of the last item seen; pass both (from nextBefore/nextBeforeId). */
  before: z.string().datetime({ offset: true }).optional(),
  beforeId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type FeedQuery = z.input<typeof FeedQuery>;

export interface FeedResponse {
  items: CapturedSignal[];
  /** Cursor for the next page: pass as `before` + `beforeId`. null = no more items. */
  nextBefore: string | null;
  nextBeforeId: string | null;
}

// ---- Voice capture (Siri Shortcut / Android automation) ----------------------------
export const VoiceCaptureBody = z.object({
  text: z.string().trim().min(1).max(10_000),
  kind: z.enum(['note', 'call_summary']).default('note'),
  occurredAt: z.string().datetime({ offset: true }).optional(),
  /** Optional client-generated id for idempotency (retries won't duplicate) */
  clientId: z.string().max(200).optional(),
  /** Capture token, as an alternative to the Authorization header (easier in iOS Shortcuts) */
  token: z.string().max(200).optional(),
});
export type VoiceCaptureBody = z.input<typeof VoiceCaptureBody>;

// ---- Errors ----------------------------------------------------------------
/** Every API error has this shape, so clients can always show `code` + `requestId`. */
export interface ApiErrorBody {
  error: { code: string; message: string; requestId: string; details?: unknown };
}
