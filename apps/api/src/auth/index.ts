/**
 * Built-in email/password auth (bcrypt + JWT). Everything auth-related lives in this
 * folder, so swapping to Clerk/Auth0 later means replacing `authenticate` and these routes.
 */
import bcrypt from 'bcryptjs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import jwt from 'jsonwebtoken';
import { LoginBody, RegisterBody, type AuthResponse, type User } from '@omvrti/shared';
import { config } from '../config';
import { query } from '../db/pool';
import { AppError, conflict, parse, unauthorized } from '../lib/errors';

export interface AuthUser {
  id: string;
  email: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

interface UserRow {
  id: string;
  email: string;
  full_name: string | null;
  password_hash: string;
  created_at: string;
}

const toUser = (r: UserRow): User => ({ id: r.id, email: r.email, fullName: r.full_name, createdAt: r.created_at });

export const signToken = (u: AuthUser) =>
  jwt.sign({ email: u.email }, config.JWT_SECRET, { subject: u.id, expiresIn: config.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'] });

/** preHandler: requires `Authorization: Bearer <jwt>` and sets req.user. */
export async function authenticate(req: FastifyRequest) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) throw unauthorized('Missing Authorization: Bearer <token> header');
  try {
    const payload = jwt.verify(header.slice(7), config.JWT_SECRET) as jwt.JwtPayload;
    req.user = { id: payload.sub!, email: payload.email };
    req.log = req.log.child({ userId: payload.sub });
  } catch (err) {
    throw unauthorized(`Invalid token: ${(err as Error).message}`);
  }
}

// --- naive login throttle (in-memory, per email+ip) ---------------------------
const attempts = new Map<string, { count: number; resetAt: number }>();
function throttle(key: string) {
  const now = Date.now();
  if (attempts.size > 1000) for (const [k, v] of attempts) if (v.resetAt < now) attempts.delete(k);
  const a = attempts.get(key);
  if (!a || a.resetAt < now) {
    attempts.set(key, { count: 1, resetAt: now + 15 * 60_000 });
    return;
  }
  if (++a.count > 10) throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many login attempts. Try again in 15 minutes.');
}

export async function authRoutes(app: FastifyInstance) {
  app.post('/v1/auth/register', async (req, reply): Promise<AuthResponse> => {
    const body = parse(RegisterBody, req.body);
    const hash = await bcrypt.hash(body.password, 10);
    try {
      const { rows } = await query<UserRow>(
        `INSERT INTO users (email, full_name, password_hash, auth_provider_id)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [body.email, body.fullName ?? null, hash, `local:${body.email}`],
      );
      const user = rows[0]!;
      req.log.info({ userId: user.id }, 'User registered');
      reply.code(201);
      return { token: signToken(user), user: toUser(user) };
    } catch (err) {
      if ((err as any).code === '23505') throw conflict('An account with this email already exists');
      throw err;
    }
  });

  app.post('/v1/auth/login', async (req): Promise<AuthResponse> => {
    const body = parse(LoginBody, req.body);
    throttle(`${body.email}|${req.ip}`);
    const { rows } = await query<UserRow>('SELECT * FROM users WHERE email = $1', [body.email]);
    const user = rows[0];
    if (!user || !(await bcrypt.compare(body.password, user.password_hash))) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    }
    return { token: signToken(user), user: toUser(user) };
  });

  app.get('/v1/auth/me', { preHandler: authenticate }, async (req) => {
    const { rows } = await query<UserRow>('SELECT * FROM users WHERE id = $1', [req.user!.id]);
    if (!rows[0]) throw unauthorized('User no longer exists');
    return { user: toUser(rows[0]) };
  });
}
