import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { pool, transaction } from './db.js';
import { demoInput, editProfile, getProfile, makeProfile, profileInput, profilePatch } from './profile.js';
import type { Profile } from './profile.js';
import { HttpError } from './http.js';
import { modelMode } from './model.js';

function deriveKey(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, (error, value) => error ? reject(error) : resolve(value));
  });
}
const cookieName = 'twiggy_session';
const ttl = { session: 7 * 86400, eval: 86400, mcp: 86400, internal: 120 } as const;
type TokenKind = keyof typeof ttl;
type Identity = { readonly userId: string; readonly kind: TokenKind };
type Credentials = { readonly email: string; readonly passwordHash: string };
const tokenPattern = /^[a-zA-Z0-9_-]{43}$/;
const loginSchema = z.object({ email: z.string().trim().toLowerCase().email().max(180), password: z.string().min(8).max(128) }).strict();
const signupSchema = demoInput.merge(loginSchema);
const evaluateSchema = profileInput.pick({ diet: true, city: true, allergens: true, budget: true }).strict();

function digest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const value = await deriveKey(password, salt);
  return `${salt.toString('hex')}:${value.toString('hex')}`;
}

async function verifyPassword(password: string, stored: string | null | undefined) {
  const [saltHex, keyHex] = stored?.split(':') ?? [];
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : Buffer.alloc(16);
  const expected = keyHex ? Buffer.from(keyHex, 'hex') : Buffer.alloc(64);
  const actual = await deriveKey(password, salt);
  return expected.length === actual.length && timingSafeEqual(expected, actual) && Boolean(stored);
}

async function storeToken(db: Pick<PoolClient, 'query'>, userId: string, kind: TokenKind) {
  const token = randomBytes(32).toString('base64url');
  await db.query(`INSERT INTO tokens(token_hash,user_id,kind,expires_at)
    VALUES ($1,$2,$3,now() + make_interval(secs => $4::double precision))`, [digest(token), userId, kind, ttl[kind]]);
  return token;
}

export function mintToken(userId: string, kind: 'mcp' | 'internal') {
  return storeToken(pool, userId, kind);
}

async function createAccount(profile: Profile, kind: 'session' | 'eval', credentials?: Credentials) {
  return transaction(async (client) => {
    const row = (await client.query<{ id: string }>(
      'INSERT INTO users(email,password_hash) VALUES ($1,$2) ON CONFLICT (email) DO NOTHING RETURNING id',
      [credentials?.email ?? null, credentials?.passwordHash ?? null],
    )).rows[0];
    if (!row) throw new HttpError('EMAIL_EXISTS', 'That email already has an account.', 409);
    await client.query(`INSERT INTO profiles(user_id,city,diet,allergens,budget_paise,address,lat,lng)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [row.id, profile.city, profile.diet, profile.allergens,
      Math.round(profile.budget * 100), profile.address, profile.lat, profile.lng]);
    return storeToken(client, row.id, kind);
  });
}

function sessionToken(req: Request) {
  const entry = req.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith(`${cookieName}=`));
  return entry?.slice(cookieName.length + 1);
}

function bearerToken(req: Request) {
  return /^Bearer\s+([a-zA-Z0-9_-]+)$/i.exec(req.headers.authorization ?? '')?.[1];
}

export function revokeToken(token: string) {
  return pool.query('DELETE FROM tokens WHERE token_hash=$1', [digest(token)]);
}

export async function verifyIdentity(req: Request, surface: 'web' | 'mcp'): Promise<Identity> {
  const bearer = bearerToken(req);
  const cookie = surface === 'web' && !req.headers.authorization ? sessionToken(req) : undefined;
  const token = bearer ?? cookie;
  if (!token || !tokenPattern.test(token)) throw new HttpError('UNAUTHENTICATED', 'A valid sign-in or bearer token is required.', 401);
  const kinds = surface === 'mcp' ? ['mcp', 'internal', 'eval'] : bearer ? ['eval'] : ['session'];
  const result = await pool.query<Identity>(`SELECT user_id AS "userId",kind FROM tokens
    WHERE token_hash=$1 AND kind=ANY($2::text[]) AND expires_at > now()`, [digest(token), kinds]);
  const identity = result.rows[0];
  if (!identity) throw new HttpError('UNAUTHENTICATED', 'The credential is invalid or expired.', 401);
  return identity;
}

function cookieOptions(req: Request) {
  return { httpOnly: true, secure: req.secure || process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/' };
}

function setSession(req: Request, res: Response, token: string, profile: Profile) {
  res.cookie(cookieName, token, { ...cookieOptions(req), maxAge: ttl.session * 1000 }).json({ profile, mode: modelMode() });
}

export const auth = Router();

auth.post('/auth/signup', async (req, res) => {
  const input = signupSchema.parse(req.body);
  const profile = makeProfile(input);
  const token = await createAccount(profile, 'session', { email: input.email, passwordHash: await hashPassword(input.password) });
  setSession(req, res, token, profile);
});

auth.post('/auth/login', async (req, res) => {
  const input = loginSchema.parse(req.body);
  const account = (await pool.query<{ id: string; password_hash: string | null }>(
    'SELECT id,password_hash FROM users WHERE email=$1', [input.email],
  )).rows[0];
  if (!await verifyPassword(input.password, account?.password_hash) || !account) {
    throw new HttpError('INVALID_LOGIN', 'Email or password is incorrect.', 401);
  }
  const profile = await getProfile(account.id);
  setSession(req, res, await storeToken(pool, account.id, 'session'), profile);
});

auth.post('/auth/demo', async (req, res) => {
  const profile = makeProfile(demoInput.parse(req.body ?? {}));
  setSession(req, res, await createAccount(profile, 'session'), profile);
});

auth.post('/auth/logout', async (req, res) => {
  const token = sessionToken(req);
  if (token && tokenPattern.test(token)) await revokeToken(token);
  res.clearCookie(cookieName, cookieOptions(req)).json({ ok: true });
});

auth.get('/me', async (req, res) => {
  const { userId } = await verifyIdentity(req, 'web');
  res.json({ profile: await getProfile(userId), mode: modelMode() });
});

auth.patch('/profile', async (req, res) => {
  const { userId } = await verifyIdentity(req, 'web');
  res.json({ profile: await editProfile(userId, profilePatch.parse(req.body)), mode: modelMode() });
});

auth.post('/eval/token', async (req, res) => {
  const profile = makeProfile(evaluateSchema.parse(req.body));
  res.json({ token: await createAccount(profile, 'eval') });
});

auth.post('/mcp/token', async (req, res) => {
  const { userId, kind } = await verifyIdentity(req, 'web');
  if (kind !== 'session') throw new HttpError('SESSION_REQUIRED', 'Sign in through the web app to mint a token.', 403);
  res.json({ token: await mintToken(userId, 'mcp') });
});
