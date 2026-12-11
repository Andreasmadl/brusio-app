import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Me, UserStatus } from '@brusio/shared';
import { config } from './config.js';
import { getDb, now } from './db/index.js';
import { normalizeCode, readableCode, sha256 } from './util.js';
import { basePerms, ownerId, topPos, userRoleIds } from './perms.js';

export const SESSION_COOKIE = 'brusio_sess';
const DAY = 86_400_000;

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  pin_hash?: string | null;
  disabled_at: number | null;
  bio?: string | null;
  pronouns?: string | null;
  banner_color?: string | null;
  status?: UserStatus;
  custom_status?: string | null;
  custom_emoji?: string | null;
}

export const toMe = (u: UserRow): Me => ({
  id: u.id,
  username: u.username,
  displayName: u.display_name,
  roles: userRoleIds(u.id),
  perms: basePerms(u.id),
  isOwner: u.id === ownerId(),
  topPosition: topPos(u.id),
  hasPin: !!u.pin_hash,
  bio: u.bio ?? null,
  pronouns: u.pronouns ?? null,
  bannerColor: u.banner_color ?? null,
  status: u.status ?? 'online',
  customStatus: u.custom_status ?? null,
  customEmoji: u.custom_emoji ?? null,
});

/** utente completo per id (per le risposte con «Me») */
export const meById = (id: string): Me | null => {
  const u = getDb().prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  return u ? toMe(u) : null;
};

// ── PIN (scrypt, confronto a tempo costante) ───────────────────────────────
export function hashPin(pin: string): string {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pin, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}
export function verifyPin(pin: string, stored: string): boolean {
  const [alg, salt, key] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !key) return false;
  const want = Buffer.from(key, 'base64');
  const got = crypto.scryptSync(pin, Buffer.from(salt, 'base64'), want.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(want, got);
}

export function createSession(reply: FastifyReply, userId: string, userAgent?: string) {
  const token = crypto.randomBytes(32).toString('base64url');
  const t = now();
  const expires = t + config.sessionDays * DAY;
  getDb()
    .prepare(
      'INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?,?,?,?,?,?)',
    )
    .run(sha256(token), userId, t, expires, t, userAgent?.slice(0, 300) ?? null);
  setCookie(reply, token, expires);
}

function setCookie(reply: FastifyReply, token: string, expires: number) {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'lax',
    expires: new Date(expires),
  });
}

export function destroySession(req: FastifyRequest, reply: FastifyReply) {
  const token = req.cookies[SESSION_COOKIE];
  if (token) getDb().prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(token));
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

/** Utente della sessione, o null. Allunga la sessione se usata (al massimo una scrittura al giorno). */
export function sessionUser(req: FastifyRequest, reply?: FastifyReply): Me | null {
  const token = req.cookies[SESSION_COOKIE];
  if (!token) return null;
  const db = getDb();
  const row = db
    .prepare(
      `SELECT s.id_hash, s.expires_at, s.last_seen_at, u.*
         FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?`,
    )
    .get(sha256(token)) as (UserRow & { id_hash: string; expires_at: number; last_seen_at: number }) | undefined;
  const t = now();
  if (!row || row.expires_at < t || row.disabled_at) return null;
  if (t - row.last_seen_at > DAY) {
    const expires = t + config.sessionDays * DAY;
    db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id_hash = ?').run(t, expires, row.id_hash);
    if (reply) setCookie(reply, token, expires);
  }
  return toMe(row);
}

/** preHandler: 401 se non c'è una sessione valida; mette l'utente in req.user */
export async function requireUser(req: FastifyRequest, reply: FastifyReply) {
  const me = sessionUser(req, reply);
  if (!me) return reply.code(401).send({ error: 'non_autenticato' });
  req.user = me;
}

export async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
  await requireUser(req, reply);
  if (reply.sent) return;
  if (!req.user?.perms.admin) return reply.code(403).send({ error: 'solo_admin' });
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: Me;
  }
}

// ── codici monouso (riserva / primo accesso) ───────────────────────────────

export function createLoginCode(userId: string, validHours = 24): string {
  const code = readableCode();
  const t = now();
  getDb()
    .prepare('INSERT INTO login_codes (code_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)')
    .run(sha256(normalizeCode(code)), userId, t, t + validHours * 3_600_000);
  return code;
}

/** Consuma il codice: restituisce l'id utente o null. */
export function consumeLoginCode(code: string): string | null {
  const db = getDb();
  const h = sha256(normalizeCode(code));
  const t = now();
  return db.transaction(() => {
    const row = db
      .prepare(
        `SELECT c.user_id FROM login_codes c JOIN users u ON u.id = c.user_id
          WHERE c.code_hash = ? AND c.used_at IS NULL AND c.expires_at > ? AND u.disabled_at IS NULL`,
      )
      .get(h, t) as { user_id: string } | undefined;
    if (!row) return null;
    db.prepare('UPDATE login_codes SET used_at = ? WHERE code_hash = ?').run(t, h);
    return row.user_id;
  })();
}
