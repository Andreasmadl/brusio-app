// Account: inviti, passkey (registrazione e accesso), profilo.
// Le sfide WebAuthn stanno in memoria per 5 minuti, legate a un "flowId" casuale.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { convertAvatar } from '../media/avatar.js';
import { MediaError } from '../media/convert.js';
import type { FastifyInstance } from 'fastify';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { NAME_RULES, pinProblem, type InviteInfo, type PasskeyInfo } from '@brusio/shared';
import { invalidatePerms, roleById } from '../perms.js';
import { config } from '../config.js';
import { getDb, now } from '../db/index.js';
import { createSession, hashPin, meById, requireUser, toMe, verifyPin } from '../auth.js';
import { newId, sha256 } from '../util.js';
import { bus } from '../bus.js';

const rpID = new URL(config.publicOrigin).hostname;
const origin = config.publicOrigin;
const RP_NAME = 'Brusio';
const FLOW_TTL = 5 * 60_000;

type Flow =
  | { kind: 'invite'; challenge: string; inviteId: string; userId: string; displayName: string; expires: number }
  | { kind: 'add'; challenge: string; userId: string; expires: number }
  | { kind: 'login'; challenge: string; expires: number };

const flows = new Map<string, Flow>();
function putFlow(f: Flow): string {
  const t = now();
  for (const [k, v] of flows) if (v.expires < t) flows.delete(k);
  if (flows.size > 500) flows.clear(); // difesa da riempimento
  const id = crypto.randomBytes(16).toString('base64url');
  flows.set(id, f);
  return id;
}
function takeFlow<K extends Flow['kind']>(id: unknown, kind: K): Extract<Flow, { kind: K }> | null {
  const f = typeof id === 'string' ? flows.get(id) : undefined;
  if (!f) return null;
  flows.delete(id as string);
  if (f.kind !== kind || f.expires < now()) return null;
  return f as Extract<Flow, { kind: K }>;
}

interface InviteRow {
  id: string;
  expires_at: number;
  max_uses: number;
  uses: number;
  revoked_at: number | null;
  created_by_name: string;
  kind: 'personale' | 'gruppo';
  role_id: string | null;
}

function inviteByToken(token: string): InviteRow | undefined {
  return getDb()
    .prepare(
      `SELECT i.id, i.expires_at, i.max_uses, i.uses, i.revoked_at, i.kind, i.role_id, u.display_name AS created_by_name
         FROM invites i JOIN users u ON u.id = i.created_by WHERE i.token_hash = ?`,
    )
    .get(sha256(token)) as InviteRow | undefined;
}

function inviteState(row: InviteRow | undefined): InviteInfo {
  if (!row) return { valid: false, reason: 'inesistente' };
  if (row.revoked_at) return { valid: false, reason: 'revocato' };
  if (row.expires_at < now()) return { valid: false, reason: 'scaduto' };
  if (row.uses >= row.max_uses) return { valid: false, reason: 'esaurito' };
  return { valid: true, invitedBy: row.created_by_name, expiresAt: row.expires_at, kind: row.kind, joinedCount: row.uses };
}

/** nome visibile: 2-32 caratteri, niente caratteri di controllo */
export function cleanName(raw: unknown): string | null {
  const s = String(raw ?? '')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length >= NAME_RULES.min && s.length <= NAME_RULES.max ? s : null;
}

/** username interno (solo per la riga di comando), ricavato dal nome e reso unico */
function uniqueUsername(displayName: string): string {
  const base =
    displayName
      .normalize('NFKD')
      .replace(/[^\w.-]/g, '')
      .toLowerCase()
      .slice(0, 24) || 'utente';
  const db = getDb();
  let u = base.length >= 2 ? base : `${base}-utente`;
  for (let i = 2; db.prepare('SELECT 1 FROM users WHERE username = ?').get(u); i++) u = `${base}${i}`;
  return u;
}

function passkeyLabel(ua: string | undefined): string {
  const s = ua ?? '';
  const os = /Windows/.test(s) ? 'Windows' : /iPhone|iPad/.test(s) ? 'iPhone/iPad' : /Android/.test(s) ? 'Android' : /Mac OS/.test(s) ? 'Mac' : 'Dispositivo';
  const app = /Brusio|Tauri/.test(s) ? 'app' : /Firefox/.test(s) ? 'Firefox' : /Edg\//.test(s) ? 'Edge' : /Chrome/.test(s) ? 'Chrome' : /Safari/.test(s) ? 'Safari' : '';
  return [os, app].filter(Boolean).join(' · ');
}

function savePasskey(userId: string, cred: { id: string; publicKey: Uint8Array; counter: number; transports?: string[] }, label: string) {
  getDb()
    .prepare(
      'INSERT INTO passkeys (credential_id, user_id, public_key, counter, transports, label, created_at) VALUES (?,?,?,?,?,?,?)',
    )
    .run(cred.id, userId, Buffer.from(cred.publicKey), cred.counter, JSON.stringify(cred.transports ?? []), label, now());
}

const regOptions = (userId: string, displayName: string, exclude: { id: string; transports?: string[] }[]) =>
  generateRegistrationOptions({
    rpName: RP_NAME,
    rpID,
    userName: displayName,
    userDisplayName: displayName,
    userID: new TextEncoder().encode(userId),
    attestationType: 'none',
    excludeCredentials: exclude,
    authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
  });

export async function accountRoutes(app: FastifyInstance) {
  const strict = { config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } };

  // ── inviti (pubblico: chi ha il link) ───────────────────────────────────
  app.get<{ Params: { token: string } }>('/api/invites/:token', strict, async (req) => inviteState(inviteByToken(req.params.token)));

  /** passo 1: nome scelto → opzioni per creare la passkey */
  app.post<{ Params: { token: string }; Body: { displayName?: string } }>(
    '/api/invites/:token/passkey/options',
    strict,
    async (req, reply) => {
      const st = inviteState(inviteByToken(req.params.token));
      if (!st.valid) return reply.code(410).send({ error: `invito_${st.reason}` });
      const displayName = cleanName(req.body?.displayName);
      if (!displayName) return reply.code(400).send({ error: 'nome_non_valido' });
      const userId = newId();
      const options = await regOptions(userId, displayName, []);
      const flowId = putFlow({
        kind: 'invite',
        challenge: options.challenge,
        inviteId: inviteByToken(req.params.token)!.id,
        userId,
        displayName,
        expires: now() + FLOW_TTL,
      });
      return { flowId, options };
    },
  );

  /** crea l'account consumando un uso dell'invito (con passkey, oppure senza: la aggiungerà dopo) */
  function createFromInvite(token: string, inviteId: string, userId: string, displayName: string, pinHash: string | null = null): 'ok' | string {
    const db = getDb();
    const res = db.transaction(() => {
      const row = inviteByToken(token);
      const st = inviteState(row);
      if (!st.valid || row!.id !== inviteId) return `invito_${st.reason ?? 'cambiato'}`;
      db.prepare('UPDATE invites SET uses = uses + 1 WHERE id = ?').run(inviteId);
      // entra nel gruppo scelto da chi ha creato l'invito (di solito «amici»)
      db.prepare(
        'INSERT INTO users (id, username, display_name, role, grp, created_at, invite_id, pin_hash) VALUES (?,?,?,?,?,?,?,?)',
      ).run(userId, uniqueUsername(displayName), displayName, 'member', 'amici', now(), inviteId, pinHash);
      // ruolo dato dall'invito (se esiste ancora)
      if (row!.role_id && roleById(row!.role_id)) db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?,?)').run(userId, row!.role_id);
      return 'ok';
    })();
    invalidatePerms(); // il nuovo account ha il suo ruolo
    return res;
  }

  /** account dall'invito con nome utente + PIN invece della passkey */
  app.post<{ Params: { token: string }; Body: { displayName?: string; pin?: string } }>(
    '/api/invites/:token/pin',
    strict,
    async (req, reply) => {
      const row = inviteByToken(req.params.token);
      const st = inviteState(row);
      if (!st.valid) return reply.code(410).send({ error: `invito_${st.reason}` });
      const displayName = cleanName(req.body?.displayName);
      if (!displayName) return reply.code(400).send({ error: 'nome_non_valido' });
      const pin = String(req.body?.pin ?? '');
      const bad = pinProblem(pin);
      if (bad) return reply.code(400).send({ error: 'pin_non_valido', message: bad });
      const userId = newId();
      const r = createFromInvite(req.params.token, row!.id, userId, displayName, hashPin(pin));
      if (r !== 'ok') return reply.code(410).send({ error: r });
      createSession(reply, userId, req.headers['user-agent']);
      bus.emit({ type: 'users' });
      return meById(userId);
    },
  );

  // ── accesso con nome utente + PIN ──────────────────────────────────────
  // 5 errori → account bloccato 15 minuti (oltre al limite per indirizzo). Stessa risposta se l'utente non c'è.
  const PIN_MAX_FAILS = 5;
  const PIN_LOCK_MS = 15 * 60_000;
  const DUMMY_HASH = hashPin('000000-finto');
  app.post<{ Body: { username?: string; pin?: string } }>(
    '/api/auth/pin',
    { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } },
    async (req, reply) => {
      const username = String(req.body?.username ?? '').trim().slice(0, 40);
      const pin = String(req.body?.pin ?? '').slice(0, 20);
      const db = getDb();
      type PinRow = { id: string; pin_hash: string | null; pin_failed: number; pin_locked_until: number | null; disabled_at: number | null };
      const cols = 'SELECT id, pin_hash, pin_failed, pin_locked_until, disabled_at FROM users';
      // nome utente (@...) oppure il nome che vedono gli altri, se è di una sola persona
      let u = db.prepare(`${cols} WHERE username = ? COLLATE NOCASE`).get(username.replace(/^@/, '')) as PinRow | undefined;
      if (!u) {
        const byName = db.prepare(`${cols} WHERE display_name = ? COLLATE NOCASE`).all(username) as PinRow[];
        if (byName.length === 1) u = byName[0];
      }
      const t = now();
      if (u?.pin_locked_until && u.pin_locked_until > t) {
        const min = Math.ceil((u.pin_locked_until - t) / 60_000);
        return reply.code(429).send({ error: 'bloccato', message: `Troppi tentativi: riprova tra ${min} minut${min === 1 ? 'o' : 'i'}.` });
      }
      const ok = verifyPin(pin, u?.pin_hash ?? DUMMY_HASH) && !!u?.pin_hash && !u.disabled_at;
      if (!ok) {
        if (u?.pin_hash) {
          const fails = u.pin_failed + 1;
          if (fails >= PIN_MAX_FAILS) db.prepare('UPDATE users SET pin_failed = 0, pin_locked_until = ? WHERE id = ?').run(t + PIN_LOCK_MS, u.id);
          else db.prepare('UPDATE users SET pin_failed = ? WHERE id = ?').run(fails, u.id);
        }
        return reply.code(401).send({ error: 'credenziali', message: 'Nome utente o PIN sbagliati.' });
      }
      db.prepare('UPDATE users SET pin_failed = 0, pin_locked_until = NULL WHERE id = ?').run(u!.id);
      createSession(reply, u!.id, req.headers['user-agent']);
      return meById(u!.id);
    },
  );

  /** imposto o cambio il mio PIN (sono già dentro: basta la sessione) */
  app.put<{ Body: { pin?: string } }>('/api/me/pin', { preHandler: requireUser, ...strict }, async (req, reply) => {
    const pin = String(req.body?.pin ?? '');
    const bad = pinProblem(pin);
    if (bad) return reply.code(400).send({ error: 'pin_non_valido', message: bad });
    getDb().prepare('UPDATE users SET pin_hash = ?, pin_failed = 0, pin_locked_until = NULL WHERE id = ?').run(hashPin(pin), req.user!.id);
    return meById(req.user!.id);
  });

  app.delete('/api/me/pin', { preHandler: requireUser }, async (req) => {
    getDb().prepare('UPDATE users SET pin_hash = NULL, pin_failed = 0, pin_locked_until = NULL WHERE id = ?').run(req.user!.id);
    return meById(req.user!.id);
  });

  app.post<{ Params: { token: string }; Body: { flowId?: string; response?: RegistrationResponseJSON } }>(
    '/api/invites/:token/passkey/verify',
    strict,
    async (req, reply) => {
      const f = takeFlow(req.body?.flowId, 'invite');
      if (!f || !req.body?.response) return reply.code(400).send({ error: 'sessione_scaduta' });
      const v = await verifyRegistrationResponse({
        response: req.body.response,
        expectedChallenge: f.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: false,
      }).catch((e: unknown) => {
        req.log.warn({ err: e }, 'registrazione passkey non valida');
        return null;
      });
      if (!v?.verified) return reply.code(400).send({ error: 'passkey_non_valida' });
      const r = createFromInvite(req.params.token, f.inviteId, f.userId, f.displayName);
      if (r !== 'ok') return reply.code(410).send({ error: r });
      savePasskey(f.userId, v.registrationInfo.credential, passkeyLabel(req.headers['user-agent']));
      createSession(reply, f.userId, req.headers['user-agent']);
      bus.emit({ type: 'users' });
      return toMe(getDb().prepare('SELECT * FROM users WHERE id = ?').get(f.userId) as Parameters<typeof toMe>[0]);
    },
  );

  /** riserva: il dispositivo non sa creare passkey → account senza, da completare dopo */
  app.post<{ Params: { token: string }; Body: { displayName?: string } }>(
    '/api/invites/:token/accept',
    strict,
    async (req, reply) => {
      const row = inviteByToken(req.params.token);
      const st = inviteState(row);
      if (!st.valid) return reply.code(410).send({ error: `invito_${st.reason}` });
      const displayName = cleanName(req.body?.displayName);
      if (!displayName) return reply.code(400).send({ error: 'nome_non_valido' });
      const userId = newId();
      const r = createFromInvite(req.params.token, row!.id, userId, displayName);
      if (r !== 'ok') return reply.code(410).send({ error: r });
      createSession(reply, userId, req.headers['user-agent']);
      bus.emit({ type: 'users' });
      return toMe(getDb().prepare('SELECT * FROM users WHERE id = ?').get(userId) as Parameters<typeof toMe>[0]);
    },
  );

  // ── accesso con passkey (discoverable: niente nome da scrivere) ─────────
  app.post('/api/auth/passkey/options', strict, async () => {
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'preferred' });
    return { flowId: putFlow({ kind: 'login', challenge: options.challenge, expires: now() + FLOW_TTL }), options };
  });

  app.post<{ Body: { flowId?: string; response?: AuthenticationResponseJSON } }>(
    '/api/auth/passkey/verify',
    strict,
    async (req, reply) => {
      const f = takeFlow(req.body?.flowId, 'login');
      const resp = req.body?.response;
      if (!f || !resp?.id) return reply.code(400).send({ error: 'sessione_scaduta' });
      const db = getDb();
      const pk = db
        .prepare(
          `SELECT p.credential_id, p.user_id, p.public_key, p.counter, p.transports, u.disabled_at
             FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.credential_id = ?`,
        )
        .get(resp.id) as
        | { credential_id: string; user_id: string; public_key: Buffer; counter: number; transports: string | null; disabled_at: number | null }
        | undefined;
      if (!pk) return reply.code(401).send({ error: 'passkey_sconosciuta' });
      if (pk.disabled_at) return reply.code(403).send({ error: 'utente_bloccato' });
      const v = await verifyAuthenticationResponse({
        response: resp,
        expectedChallenge: f.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: false,
        credential: {
          id: pk.credential_id,
          publicKey: new Uint8Array(pk.public_key),
          counter: pk.counter,
          transports: JSON.parse(pk.transports ?? '[]') as string[],
        },
      }).catch((e: unknown) => {
        req.log.warn({ err: e }, 'accesso passkey non valido');
        return null;
      });
      if (!v?.verified) return reply.code(401).send({ error: 'passkey_non_valida' });
      db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE credential_id = ?').run(
        v.authenticationInfo.newCounter,
        now(),
        pk.credential_id,
      );
      createSession(reply, pk.user_id, req.headers['user-agent']);
      return toMe(db.prepare('SELECT * FROM users WHERE id = ?').get(pk.user_id) as Parameters<typeof toMe>[0]);
    },
  );

  // ── le mie passkey e il mio profilo ─────────────────────────────────────
  app.get('/api/me/passkeys', { preHandler: requireUser }, async (req) => {
    const rows = getDb()
      .prepare('SELECT credential_id, label, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at')
      .all(req.user!.id) as { credential_id: string; label: string | null; created_at: number; last_used_at: number | null }[];
    return rows.map(
      (r): PasskeyInfo => ({ id: r.credential_id, label: r.label ?? 'Passkey', createdAt: r.created_at, lastUsedAt: r.last_used_at }),
    );
  });

  app.post('/api/me/passkeys/options', { preHandler: requireUser, ...strict }, async (req) => {
    const me = req.user!;
    const existing = getDb().prepare('SELECT credential_id, transports FROM passkeys WHERE user_id = ?').all(me.id) as {
      credential_id: string;
      transports: string | null;
    }[];
    const options = await regOptions(
      me.id,
      me.displayName,
      existing.map((e) => ({ id: e.credential_id, transports: JSON.parse(e.transports ?? '[]') as string[] })),
    );
    return { flowId: putFlow({ kind: 'add', challenge: options.challenge, userId: me.id, expires: now() + FLOW_TTL }), options };
  });

  app.post<{ Body: { flowId?: string; response?: RegistrationResponseJSON } }>(
    '/api/me/passkeys/verify',
    { preHandler: requireUser, ...strict },
    async (req, reply) => {
      const f = takeFlow(req.body?.flowId, 'add');
      if (!f || f.userId !== req.user!.id || !req.body?.response) return reply.code(400).send({ error: 'sessione_scaduta' });
      const v = await verifyRegistrationResponse({
        response: req.body.response,
        expectedChallenge: f.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: false,
      }).catch(() => null);
      if (!v?.verified) return reply.code(400).send({ error: 'passkey_non_valida' });
      savePasskey(f.userId, v.registrationInfo.credential, passkeyLabel(req.headers['user-agent']));
      return { ok: true };
    },
  );

  app.delete<{ Params: { id: string } }>('/api/me/passkeys/:id', { preHandler: requireUser }, async (req, reply) => {
    const r = getDb().prepare('DELETE FROM passkeys WHERE credential_id = ? AND user_id = ?').run(req.params.id, req.user!.id);
    if (!r.changes) return reply.code(404).send({ error: 'non_trovata' });
    return { ok: true };
  });

  // ── foto profilo ─────────────────────────────────────────────────────────
  fs.mkdirSync(config.avatarsDir, { recursive: true });
  app.get<{ Params: { file: string } }>('/avatars/:file', { preHandler: requireUser }, async (req, reply) => {
    const m = /^([a-f0-9]{64})\.webp$/.exec(req.params.file);
    const f = m && path.join(config.avatarsDir, `${m[1]}.webp`);
    if (!f || !fs.existsSync(f)) return reply.code(404).send({ error: 'non_trovata' });
    reply.header('Cache-Control', 'private, max-age=31536000, immutable');
    reply.type('image/webp');
    return fs.createReadStream(f);
  });

  app.register(async (scope) => {
    scope.addContentTypeParser(/^image\//, { parseAs: 'buffer', bodyLimit: 8 * 1024 * 1024 }, (_r, body, done) => done(null, body));
    scope.put(
      '/api/me/avatar',
      { preHandler: requireUser, bodyLimit: 8 * 1024 * 1024, config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } },
      async (req, reply) => {
        const body = req.body as Buffer;
        if (!Buffer.isBuffer(body) || body.length < 50) return reply.code(400).send({ error: 'immagine_non_valida' });
        try {
          const { hash, data } = await convertAvatar(body);
          const dest = path.join(config.avatarsDir, `${hash}.webp`);
          if (!fs.existsSync(dest)) fs.writeFileSync(dest, data);
          getDb().prepare('UPDATE users SET avatar = ? WHERE id = ?').run(hash, req.user!.id);
          bus.emit({ type: 'users' });
          return { avatar: `${hash}.webp` };
        } catch (e) {
          if (e instanceof MediaError) return reply.code(400).send({ error: e.code, message: e.message });
          throw e;
        }
      },
    );
  });

  app.delete('/api/me/avatar', { preHandler: requireUser }, async (req) => {
    getDb().prepare('UPDATE users SET avatar = NULL WHERE id = ?').run(req.user!.id);
    bus.emit({ type: 'users' });
    return { ok: true };
  });

  // ── soprannomi personali (li vedo solo io) ───────────────────────────────
  app.get('/api/me/nicknames', { preHandler: requireUser }, async (req) => {
    const rows = getDb().prepare('SELECT target_id, nickname FROM nicknames WHERE owner_id = ?').all(req.user!.id) as {
      target_id: string;
      nickname: string;
    }[];
    return Object.fromEntries(rows.map((r) => [r.target_id, r.nickname]));
  });

  app.put<{ Params: { userId: string }; Body: { nickname?: string } }>(
    '/api/me/nicknames/:userId',
    { preHandler: requireUser },
    async (req, reply) => {
      const db = getDb();
      const me = req.user!.id;
      const target = req.params.userId;
      if (target === me) return reply.code(400).send({ error: 'non_a_te_stesso' });
      if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(target)) return reply.code(404).send({ error: 'non_trovato' });
      const raw = String(req.body?.nickname ?? '').trim();
      if (!raw) {
        db.prepare('DELETE FROM nicknames WHERE owner_id = ? AND target_id = ?').run(me, target);
        return { ok: true, nickname: null };
      }
      const nick = cleanName(raw);
      if (!nick) return reply.code(400).send({ error: 'nome_non_valido' });
      db.prepare(
        'INSERT INTO nicknames (owner_id, target_id, nickname) VALUES (?,?,?) ON CONFLICT(owner_id, target_id) DO UPDATE SET nickname = excluded.nickname',
      ).run(me, target, nick);
      return { ok: true, nickname: nick };
    },
  );

  app.put<{ Body: { displayName?: string; bio?: string | null; pronouns?: string | null; bannerColor?: string | null } }>(
    '/api/me/profile',
    { preHandler: requireUser },
    async (req, reply) => {
      const b = req.body ?? {};
      const db = getDb();
      const id = req.user!.id;
      if (b.displayName !== undefined) {
        const name = cleanName(b.displayName);
        if (!name) return reply.code(400).send({ error: 'nome_non_valido' });
        db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(name, id);
      }
      if (b.bio !== undefined) db.prepare('UPDATE users SET bio = ? WHERE id = ?').run(String(b.bio ?? '').trim().slice(0, 190) || null, id);
      if (b.pronouns !== undefined) db.prepare('UPDATE users SET pronouns = ? WHERE id = ?').run(String(b.pronouns ?? '').trim().slice(0, 40) || null, id);
      if (b.bannerColor !== undefined) {
        if (b.bannerColor !== null && !/^#[0-9a-fA-F]{6}$/.test(b.bannerColor)) return reply.code(400).send({ error: 'colore_non_valido' });
        db.prepare('UPDATE users SET banner_color = ? WHERE id = ?').run(b.bannerColor, id);
      }
      bus.emit({ type: 'users' });
      return meById(id);
    },
  );
}
