// Pannello di gestione: inviti, persone, ruoli, canali, moderazione. Ogni rotta controlla il suo permesso.
// Gerarchia come su Discord: si gestisce solo chi/cosa sta SOTTO il proprio ruolo più alto (il proprietario può tutto).
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  CHANNEL_PERMS,
  PERM_INFO,
  pinProblem,
  type AdminInvite,
  type AdminUser,
  type ChannelPermKey,
  type CreatedInvite,
  type PermKey,
  type Perms,
  type RoleInfo,
} from '@brusio/shared';
import { config } from '../config.js';
import { getDb, now } from '../db/index.js';
import { createLoginCode, hashPin, requireUser } from '../auth.js';
import {
  groupInfo,
  kickUser,
  listChannels,
  presence,
  refreshAllVoicePerms,
  refreshVoicePerms,
  roomName,
  roomService,
  sendTo,
  serverDeafened,
  silenced,
  userSessions,
} from '../livekit/index.js';
import {
  allRoles,
  basePerms,
  channelOverrides,
  channelPerms,
  cleanPerms,
  invalidatePerms,
  outranks,
  ownerId,
  roleById,
  topPos,
  userRoleIds,
} from '../perms.js';
import { newId, sha256 } from '../util.js';
import fs from 'node:fs';
import path from 'node:path';
import { convertAvatar } from '../media/avatar.js';
import { MediaError } from '../media/convert.js';
import { bus } from '../bus.js';
import { cleanName } from './accounts.js';

const HOUR = 3_600_000;

interface InviteRow {
  id: string;
  kind: 'personale' | 'gruppo';
  role_id: string | null;
  joined: string | null;
  note: string | null;
  created_at: number;
  expires_at: number;
  max_uses: number;
  uses: number;
  revoked_at: number | null;
  created_by_name: string;
}
const toInvite = (r: InviteRow): AdminInvite => ({
  id: r.id,
  kind: r.kind,
  roleId: r.role_id && roleById(r.role_id) ? r.role_id : null,
  joined: r.joined ? r.joined.split('\u0001') : [],
  note: r.note,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  maxUses: r.max_uses,
  uses: r.uses,
  revoked: !!r.revoked_at,
  createdBy: r.created_by_name,
});

/** i canali cambiano: ogni client li rilegge con i suoi permessi (vedi /api/events) */
export const announceChannels = () => bus.emit({ type: 'channels', channels: [] });
/** ruoli o eccezioni cambiati: tutti rileggono me, ruoli e canali; chi è in voce riceve i nuovi permessi */
async function permsChanged() {
  invalidatePerms();
  bus.emit({ type: 'roles' });
  bus.emit({ type: 'perms' });
  announceChannels();
  await refreshAllVoicePerms().catch(() => {});
}

const userExists = (id: string) => !!getDb().prepare('SELECT 1 FROM users WHERE id = ?').get(id);
const deny = (reply: FastifyReply, message = 'Non hai il permesso per farlo.') => reply.code(403).send({ error: 'non_permesso', message });
const bad = (reply: FastifyReply, message: string) => reply.code(400).send({ error: 'non_valido', message });

export async function adminRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireUser);
  /** ho questo permesso a livello di gruppo */
  const need = (req: { user?: { id: string } }, key: PermKey) => !!req.user && !!basePerms(req.user.id)[key];
  /** posso gestire questo ruolo: sta sotto il mio ruolo più alto (everyone sempre) */
  const below = (meId: string, roleId: string) => {
    const r = roleById(roleId);
    return !!r && (r.isDefault || r.position < topPos(meId));
  };

  // ── inviti ───────────────────────────────────────────────────────────────
  const listInvites = () =>
    (
      getDb()
        .prepare(
          `SELECT i.*, u.display_name AS created_by_name,
                  (SELECT GROUP_CONCAT(j.display_name, char(1)) FROM users j WHERE j.invite_id = i.id) AS joined
             FROM invites i JOIN users u ON u.id = i.created_by
            WHERE i.created_at > ? ORDER BY i.created_at DESC`,
        )
        .all(now() - 30 * 24 * HOUR) as InviteRow[]
    ).map(toInvite);

  app.get('/api/admin/invites', async (req, reply) => (need(req, 'invites') ? listInvites() : deny(reply)));

  // personale = 1 persona; gruppo = un link per tutta la compagnia (2-20 persone)
  app.post<{ Body: { kind?: 'personale' | 'gruppo'; roleId?: string | null; hours?: number; maxUses?: number; note?: string } }>('/api/admin/invites', async (req, reply) => {
    if (!need(req, 'invites')) return deny(reply);
    // ruolo d'ingresso: solo uno sotto il mio; dare ruoli a chi entra richiede anche «Gestire i membri»
    const roleId = req.body?.roleId || null;
    if (roleId) {
      const r = roleById(roleId);
      if (!r || r.isDefault) return bad(reply, 'Ruolo inesistente.');
      if (!below(req.user!.id, roleId) || !need(req, 'users')) return deny(reply, 'Puoi dare solo ruoli sotto il tuo, se puoi gestire i membri.');
    }
    const kind = req.body?.kind === 'gruppo' ? 'gruppo' : 'personale';
    const hours = Math.round(Number(req.body?.hours ?? (kind === 'gruppo' ? 168 : 72)));
    const maxUses = kind === 'personale' ? 1 : Math.round(Number(req.body?.maxUses ?? 15));
    if (!(hours >= 1 && hours <= 24 * 30) || !(maxUses >= 1 && maxUses <= 20) || (kind === 'gruppo' && maxUses < 2))
      return reply.code(400).send({ error: 'valori_non_validi' });
    const note = String(req.body?.note ?? '').trim().slice(0, 60) || null;
    const token = crypto.randomBytes(18).toString('base64url');
    const id = newId();
    const t = now();
    getDb()
      .prepare('INSERT INTO invites (id, token_hash, created_by, expires_at, max_uses, note, created_at, kind, role_id) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, sha256(token), req.user!.id, t + hours * HOUR, maxUses, note, t, kind, roleId);
    const inv = listInvites().find((i) => i.id === id)!;
    const res: CreatedInvite = { ...inv, url: `${config.publicOrigin}/invito/${token}` };
    return res;
  });

  app.delete<{ Params: { id: string } }>('/api/admin/invites/:id', async (req, reply) => {
    if (!need(req, 'invites')) return deny(reply);
    const r = getDb().prepare('UPDATE invites SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now(), req.params.id);
    if (!r.changes) return reply.code(404).send({ error: 'non_trovato' });
    return { ok: true };
  });

  // ── utenti ───────────────────────────────────────────────────────────────
  app.get('/api/admin/users', async (req, reply) => {
    if (!need(req, 'users')) return deny(reply);
    const rows = getDb()
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.created_at, u.disabled_at, u.pin_hash IS NOT NULL AS has_pin,
                (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkeys,
                (SELECT MAX(last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen
           FROM users u ORDER BY u.disabled_at IS NOT NULL, u.display_name COLLATE NOCASE`,
      )
      .all() as {
      id: string;
      username: string;
      display_name: string;
      has_pin: number;
      created_at: number;
      disabled_at: number | null;
      passkeys: number;
      last_seen: number | null;
    }[];
    return rows.map(
      (r): AdminUser => ({
        id: r.id,
        username: r.username,
        displayName: r.display_name,
        roles: userRoleIds(r.id),
        isOwner: r.id === ownerId(),
        createdAt: r.created_at,
        disabled: !!r.disabled_at,
        passkeys: r.passkeys,
        hasPin: !!r.has_pin,
        lastSeenAt: r.last_seen,
      }),
    );
  });

  /** codice monouso di riserva (PC nuovo, passkey persa) */
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/code', async (req, reply) => {
    if (!need(req, 'users') || (req.params.id !== req.user!.id && !outranks(req.user!.id, req.params.id))) return deny(reply);
    const u = getDb().prepare('SELECT id FROM users WHERE id = ? AND disabled_at IS NULL').get(req.params.id);
    if (!u) return reply.code(404).send({ error: 'non_trovato' });
    return { code: createLoginCode(req.params.id) };
  });

  /** il PIN di una persona (PIN dimenticato): lo cancella, ne sceglierà uno nuovo dopo un codice di riserva */
  app.delete<{ Params: { id: string } }>('/api/admin/users/:id/pin', async (req, reply) => {
    if (!need(req, 'users') || !outranks(req.user!.id, req.params.id)) return deny(reply);
    const r = getDb().prepare('UPDATE users SET pin_hash = NULL, pin_failed = 0, pin_locked_until = NULL WHERE id = ?').run(req.params.id);
    if (!r.changes) return reply.code(404).send({ error: 'non_trovato' });
    bus.emit({ type: 'perms' });
    return { ok: true };
  });

  // ── gestione account (chi ha «Gestire i membri», su chi sta sotto) ──────────
  const manageable = (req: { user?: { id: string }; params: { id: string } }) =>
    need(req, 'users') && userExists(req.params.id) && outranks(req.user!.id, req.params.id);

  /** imposta un PIN a qualcuno (gli si comunica a voce; potrà cambiarlo da Account) */
  app.put<{ Params: { id: string }; Body: { pin?: string } }>('/api/admin/users/:id/pin', async (req, reply) => {
    if (!manageable(req)) return deny(reply);
    const pin = String(req.body?.pin ?? '');
    const problem = pinProblem(pin);
    if (problem) return bad(reply, problem);
    getDb().prepare('UPDATE users SET pin_hash = ?, pin_failed = 0, pin_locked_until = NULL WHERE id = ?').run(hashPin(pin), req.params.id);
    bus.emit({ type: 'users' });
    return { ok: true };
  });

  /** toglie tutte le passkey (dovrà entrare con PIN o con un codice d'accesso) */
  app.delete<{ Params: { id: string } }>('/api/admin/users/:id/passkeys', async (req, reply) => {
    if (!manageable(req)) return deny(reply);
    const r = getDb().prepare('DELETE FROM passkeys WHERE user_id = ?').run(req.params.id);
    return { ok: true, removed: r.changes };
  });

  /** esce da tutti i dispositivi */
  app.delete<{ Params: { id: string } }>('/api/admin/users/:id/sessions', async (req, reply) => {
    if (!manageable(req)) return deny(reply);
    const r = getDb().prepare('DELETE FROM sessions WHERE user_id = ?').run(req.params.id);
    await kickUser(req.params.id).catch(() => {});
    return { ok: true, removed: r.changes };
  });

  /** azzera l'accesso: via passkey, PIN e sessioni; restituisce un codice d'accesso nuovo */
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/reset', async (req, reply) => {
    if (!manageable(req)) return deny(reply);
    const db = getDb();
    db.transaction(() => {
      db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(req.params.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.params.id);
      db.prepare('UPDATE users SET pin_hash = NULL, pin_failed = 0, pin_locked_until = NULL WHERE id = ?').run(req.params.id);
    })();
    await kickUser(req.params.id).catch(() => {});
    bus.emit({ type: 'users' });
    return { code: createLoginCode(req.params.id) };
  });

  /** cambia il nome utente (quello per entrare col PIN) */
  app.put<{ Params: { id: string }; Body: { username?: string } }>('/api/admin/users/:id/username', async (req, reply) => {
    if (!manageable(req)) return deny(reply);
    const u = String(req.body?.username ?? '').trim().toLowerCase().replace(/^@/, '');
    if (!/^[a-z0-9._-]{2,24}$/.test(u)) return bad(reply, 'Nome utente: 2-24 caratteri tra lettere, numeri, punto, trattino.');
    const clash = getDb().prepare('SELECT 1 FROM users WHERE lower(username) = ? AND id != ?').get(u, req.params.id);
    if (clash) return bad(reply, 'Nome utente già usato.');
    getDb().prepare('UPDATE users SET username = ? WHERE id = ?').run(u, req.params.id);
    bus.emit({ type: 'users' });
    return { ok: true };
  });

  app.put<{ Params: { id: string }; Body: { roles?: string[]; disabled?: boolean; displayName?: string } }>(
    '/api/admin/users/:id',
    async (req, reply) => {
      const db = getDb();
      const id = req.params.id;
      if (!userExists(id)) return reply.code(404).send({ error: 'non_trovato' });
      const b = req.body ?? {};
      const me = req.user!;
      if (!need(req, 'users')) return deny(reply);
      // nome e blocco: solo su chi sta sotto di me (mai su me stesso)
      if ((b.displayName !== undefined || b.disabled !== undefined) && !outranks(me.id, id))
        return deny(reply, 'Puoi farlo solo con chi ha un ruolo più basso del tuo.');
      if (b.roles !== undefined) {
        if (!Array.isArray(b.roles) || b.roles.some((r) => typeof r !== 'string' || !roleById(r) || roleById(r)!.isDefault))
          return bad(reply, 'Ruoli non validi.');
        if (id !== me.id && !outranks(me.id, id)) return deny(reply, 'Puoi cambiare i ruoli solo a chi sta sotto di te.');
        const now_ = new Set(userRoleIds(id));
        const next = new Set(b.roles);
        // posso aggiungere o togliere solo ruoli sotto il mio
        for (const r of new Set([...now_, ...next])) if (now_.has(r) !== next.has(r) && !below(me.id, r)) return deny(reply, 'Quel ruolo sta sopra il tuo.');
        db.transaction(() => {
          db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(id);
          for (const r of next) db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?,?)').run(id, r);
        })();
        invalidatePerms();
        await refreshVoicePerms(id).catch(() => {});
        bus.emit({ type: 'perms' });
        bus.emit({ type: 'roles' });
        announceChannels();
      }
      if (b.displayName !== undefined) {
        const n = cleanName(b.displayName);
        if (!n) return reply.code(400).send({ error: 'nome_non_valido' });
        db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(n, id);
      }
      if (b.disabled === true) {
        db.prepare('UPDATE users SET disabled_at = ? WHERE id = ? AND disabled_at IS NULL').run(now(), id);
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
        await kickUser(id).catch(() => {});
        invalidatePerms();
      } else if (b.disabled === false) {
        db.prepare('UPDATE users SET disabled_at = NULL WHERE id = ?').run(id);
        invalidatePerms();
      }
      bus.emit({ type: 'users' });
      return { ok: true };
    },
  );

  // ── ruoli ────────────────────────────────────────────────────────────────
  const canManageRole = (meId: string, roleId: string) => need({ user: { id: meId } }, 'roles') && below(meId, roleId);
  /** non posso dare permessi che non ho (a meno di essere amministratore) */
  const exceeds = (meId: string, p: Perms) => {
    const mine = basePerms(meId);
    if (mine.admin) return null;
    for (const info of PERM_INFO) if (info.kind === 'bool' && p[info.key] && !mine[info.key]) return info.label;
    return null;
  };

  app.post<{ Body: { name?: string } }>('/api/admin/roles', async (req, reply) => {
    if (!need(req, 'roles')) return deny(reply);
    const name = cleanName(req.body?.name ?? 'nuovo ruolo');
    if (!name) return bad(reply, 'Nome non valido.');
    const db = getDb();
    if (allRoles().length >= 30) return bad(reply, 'Troppi ruoli.');
    const id = newId();
    db.transaction(() => {
      // il nuovo ruolo va subito sopra everyone; gli altri salgono di uno
      db.prepare('UPDATE roles SET position = position + 1 WHERE is_default = 0').run();
      db.prepare('INSERT INTO roles (id, name, color, position, hoist, is_default, perms, created_at) VALUES (?,?,?,?,?,?,?,?)').run(
        id, name, null, 1, 0, 0, JSON.stringify(allRoles().find((r) => r.isDefault)!.perms), now(),
      );
    })();
    await permsChanged();
    return allRoles();
  });

  app.put<{ Params: { id: string }; Body: { name?: string; color?: string | null; hoist?: boolean; perms?: unknown; move?: 'up' | 'down' } }>(
    '/api/admin/roles/:id',
    async (req, reply) => {
      const me = req.user!;
      const r = roleById(req.params.id);
      if (!r) return reply.code(404).send({ error: 'non_trovato' });
      if (!canManageRole(me.id, r.id)) return deny(reply, 'Puoi modificare solo i ruoli sotto il tuo.');
      const db = getDb();
      const b = req.body ?? {};
      if (b.name !== undefined && !r.isDefault) {
        const n = cleanName(b.name);
        if (!n) return bad(reply, 'Nome non valido.');
        db.prepare('UPDATE roles SET name = ? WHERE id = ?').run(n, r.id);
      }
      if (b.color !== undefined && !r.isDefault) {
        if (b.color !== null && !/^#[0-9a-fA-F]{6}$/.test(b.color)) return bad(reply, 'Colore non valido.');
        db.prepare('UPDATE roles SET color = ? WHERE id = ?').run(b.color, r.id);
      }
      if (b.hoist !== undefined && !r.isDefault) db.prepare('UPDATE roles SET hoist = ? WHERE id = ?').run(b.hoist ? 1 : 0, r.id);
      if (b.perms !== undefined) {
        const p = cleanPerms({ ...r.perms, ...(b.perms as object) });
        if (typeof p === 'string') return bad(reply, p);
        // controllo solo i permessi che cambio: quelli che c'erano già restano
        const added = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === 'boolean' ? v && !r.perms[k as PermKey] : v])) as unknown as Perms;
        const over = exceeds(me.id, added);
        if (over) return deny(reply, `Non puoi dare «${over}»: non ce l'hai.`);
        if (r.isDefault && p.admin) return bad(reply, 'everyone non può essere amministratore.');
        db.prepare('UPDATE roles SET perms = ? WHERE id = ?').run(JSON.stringify(p), r.id);
      }
      if (b.move && !r.isDefault) {
        const list = allRoles().filter((x) => !x.isDefault); // dall'alto in basso
        const i = list.findIndex((x) => x.id === r.id);
        const j = b.move === 'up' ? i - 1 : i + 1;
        const other = list[j];
        if (other) {
          if (!below(me.id, other.id)) return deny(reply, 'Non puoi spostarlo sopra il tuo ruolo.');
          const upd = db.prepare('UPDATE roles SET position = ? WHERE id = ?');
          db.transaction(() => {
            upd.run(other.position, r.id);
            upd.run(r.position, other.id);
          })();
        }
      }
      await permsChanged();
      return allRoles();
    },
  );

  app.delete<{ Params: { id: string } }>('/api/admin/roles/:id', async (req, reply) => {
    const r = roleById(req.params.id);
    if (!r) return reply.code(404).send({ error: 'non_trovato' });
    if (r.isDefault) return bad(reply, 'everyone non si elimina.');
    if (!canManageRole(req.user!.id, r.id)) return deny(reply);
    const db = getDb();
    db.transaction(() => {
      db.prepare('DELETE FROM roles WHERE id = ?').run(r.id);
      db.prepare("DELETE FROM channel_overrides WHERE kind = 'role' AND target_id = ?").run(r.id);
      db.prepare('UPDATE invites SET role_id = NULL WHERE role_id = ?').run(r.id);
      db.prepare('UPDATE roles SET position = position - 1 WHERE position > ?').run(r.position);
    })();
    await permsChanged();
    return allRoles();
  });

  // ── eccezioni dei canali ─────────────────────────────────────────────────
  app.get<{ Params: { id: string } }>('/api/admin/channels/:id/overrides', async (req, reply) =>
    need(req, 'channels') ? channelOverrides(req.params.id) : deny(reply),
  );

  app.put<{ Params: { id: string }; Body: { kind?: 'role' | 'user'; id?: string; allow?: string[]; deny?: string[] } }>(
    '/api/admin/channels/:id/overrides',
    async (req, reply) => {
      if (!need(req, 'channels')) return deny(reply);
      const me = req.user!;
      const ch = req.params.id;
      if (!getDb().prepare('SELECT 1 FROM channels WHERE id = ?').get(ch)) return reply.code(404).send({ error: 'non_trovato' });
      const { kind, id } = req.body ?? {};
      if ((kind !== 'role' && kind !== 'user') || !id) return bad(reply, 'Bersaglio non valido.');
      if (kind === 'role' && !below(me.id, id)) return deny(reply, 'Quel ruolo sta sopra il tuo.');
      if (kind === 'user' && (!userExists(id) || (id !== me.id && !outranks(me.id, id)))) return deny(reply);
      const ok = (l: unknown): l is ChannelPermKey[] => Array.isArray(l) && l.every((k) => (CHANNEL_PERMS as readonly string[]).includes(k as string));
      const allow = req.body?.allow ?? [];
      const den = req.body?.deny ?? [];
      if (!ok(allow) || !ok(den)) return bad(reply, 'Permessi non validi.');
      const mine = channelPerms(me.id, ch);
      if (!basePerms(me.id).admin && allow.some((k) => !mine[k])) return deny(reply, 'Non puoi consentire un permesso che non hai in questo canale.');
      const db = getDb();
      if (!allow.length && !den.length) db.prepare('DELETE FROM channel_overrides WHERE channel_id = ? AND kind = ? AND target_id = ?').run(ch, kind, id);
      else
        db.prepare(
          `INSERT INTO channel_overrides (channel_id, kind, target_id, allow, deny) VALUES (?,?,?,?,?)
           ON CONFLICT(channel_id, kind, target_id) DO UPDATE SET allow = excluded.allow, deny = excluded.deny`,
        ).run(ch, kind, id, JSON.stringify([...new Set(allow)]), JSON.stringify([...new Set(den.filter((k) => !allow.includes(k)))]));
      await permsChanged();
      return channelOverrides(ch);
    },
  );

  // ── canali ───────────────────────────────────────────────────────────────
  app.post<{ Body: { name?: string } }>('/api/admin/channels', async (req, reply) => {
    if (!need(req, 'channels')) return deny(reply);
    const name = cleanName(req.body?.name);
    if (!name) return reply.code(400).send({ error: 'nome_non_valido' });
    const db = getDb();
    if ((db.prepare('SELECT COUNT(*) AS n FROM channels').get() as { n: number }).n >= 20)
      return reply.code(400).send({ error: 'troppi_canali' });
    const pos = (db.prepare('SELECT COALESCE(MAX(position),0)+1 AS p FROM channels').get() as { p: number }).p;
    db.prepare('INSERT INTO channels (id, name, position, created_at) VALUES (?,?,?,?)').run(newId(6), name, pos, now());
    announceChannels();
    return listChannels(req.user!.id);
  });

  app.put<{ Params: { id: string }; Body: { name?: string; move?: 'up' | 'down'; userLimit?: number } }>('/api/admin/channels/:id', async (req, reply) => {
    if (!need(req, 'channels')) return deny(reply);
    const db = getDb();
    const list = listChannels(req.user!.id);
    const idx = list.findIndex((c) => c.id === req.params.id);
    if (idx < 0) return reply.code(404).send({ error: 'non_trovato' });
    if (req.body?.name !== undefined) {
      const name = cleanName(req.body.name);
      if (!name) return reply.code(400).send({ error: 'nome_non_valido' });
      db.prepare('UPDATE channels SET name = ? WHERE id = ?').run(name, req.params.id);
    }
    if (req.body?.userLimit !== undefined) {
      const n = Math.round(Number(req.body.userLimit));
      if (!(n >= 0 && n <= 99)) return bad(reply, 'Limite da 0 (nessuno) a 99.');
      db.prepare('UPDATE channels SET user_limit = ? WHERE id = ?').run(n, req.params.id);
    }
    const move = req.body?.move;
    if (move) {
      const j = move === 'up' ? idx - 1 : idx + 1;
      if (j >= 0 && j < list.length) {
        const order = list.map((c) => c.id);
        [order[idx], order[j]] = [order[j]!, order[idx]!];
        const upd = db.prepare('UPDATE channels SET position = ? WHERE id = ?');
        db.transaction(() => order.forEach((cid, i) => upd.run(i + 1, cid)))();
      }
    }
    announceChannels();
    return listChannels(req.user!.id);
  });

  app.delete<{ Params: { id: string } }>('/api/admin/channels/:id', async (req, reply) => {
    if (!need(req, 'channels')) return deny(reply);
    const db = getDb();
    if ((db.prepare('SELECT COUNT(*) AS n FROM channels').get() as { n: number }).n <= 1)
      return reply.code(400).send({ error: 'ultimo_canale', message: 'Deve restare almeno un canale.' });
    const r = db.prepare('DELETE FROM channels WHERE id = ?').run(req.params.id);
    if (!r.changes) return reply.code(404).send({ error: 'non_trovato' });
    await roomService.deleteRoom(`ch_${req.params.id}`).catch(() => {}); // chi c'era dentro viene scollegato
    invalidatePerms();
    announceChannels();
    return listChannels(req.user!.id);
  });

  // ── moderazione in voce: spostare, scollegare, silenziare, togliere l'audio ─
  /** permesso nel canale dove si trova adesso il bersaglio; serve stare sopra di lui */
  const target = async (req: { user?: { id: string }; params: { id: string } }, key: ChannelPermKey) => {
    const me = req.user!;
    if (!userExists(req.params.id)) return { err: 404 as const };
    if (!outranks(me.id, req.params.id)) return { err: 403 as const, msg: 'Puoi farlo solo con chi ha un ruolo più basso del tuo.' };
    const sessions = await userSessions(req.params.id);
    const ok = sessions.length ? sessions.some((s) => channelPerms(me.id, s.channelId)[key]) : !!basePerms(me.id)[key];
    if (!ok) return { err: 403 as const };
    return { sessions };
  };
  const fail = (reply: FastifyReply, t: { err: 403 | 404; msg?: string }) =>
    t.err === 404 ? reply.code(404).send({ error: 'non_trovato' }) : deny(reply, t.msg);

  app.post<{ Params: { id: string }; Body: { channelId?: string } }>('/api/mod/users/:id/move', async (req, reply) => {
    const t = await target(req, 'moveMembers');
    if ('err' in t) return fail(reply, t as { err: 403 | 404 });
    const channelId = String(req.body?.channelId ?? '');
    if (!listChannels(req.user!.id).some((c) => c.id === channelId && c.perms.join)) return reply.code(404).send({ error: 'canale_inesistente' });
    if (!t.sessions!.length) return reply.code(409).send({ error: 'non_in_voce', message: 'Non è in nessun canale.' });
    for (const s of t.sessions!) {
      if (s.room === roomName(channelId)) continue;
      await sendTo(s.room, req.params.id, { t: 'move', channelId, byName: req.user!.displayName });
    }
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/mod/users/:id/kick', async (req, reply) => {
    const t = await target(req, 'moveMembers');
    if ('err' in t) return fail(reply, t as { err: 403 | 404 });
    for (const s of t.sessions!) await sendTo(s.room, req.params.id, { t: 'kick', byName: req.user!.displayName }).catch(() => {});
    await new Promise((r) => setTimeout(r, 300)); // il messaggio arriva prima della disconnessione
    await kickUser(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: { on?: boolean } }>('/api/mod/users/:id/silence', async (req, reply) => {
    const t = await target(req, 'muteMembers');
    if ('err' in t) return fail(reply, t as { err: 403 | 404 });
    if (req.body?.on === false) silenced.delete(req.params.id);
    else silenced.add(req.params.id);
    await refreshVoicePerms(req.params.id);
    return { ok: true, silenced: silenced.has(req.params.id) };
  });

  app.post<{ Params: { id: string }; Body: { on?: boolean } }>('/api/mod/users/:id/deafen', async (req, reply) => {
    const t = await target(req, 'deafenMembers');
    if ('err' in t) return fail(reply, t as { err: 403 | 404 });
    if (req.body?.on === false) serverDeafened.delete(req.params.id);
    else serverDeafened.add(req.params.id);
    await refreshVoicePerms(req.params.id);
    return { ok: true, deafened: serverDeafened.has(req.params.id) };
  });

  // ── gruppo (nome e immagine) e immagini dei canali ───────────────────────
  const announceGroup = () => bus.emit({ type: 'group', group: groupInfo() });
  const setSetting = (k: string, v: string | null) =>
    getDb().prepare('INSERT INTO app_settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);

  app.put<{ Body: { name?: string; afkChannelId?: string | null; afkTimeoutMin?: number } }>('/api/admin/group', async (req, reply) => {
    if (!need(req, 'server')) return deny(reply);
    const b = req.body ?? {};
    if (b.name !== undefined) {
      const raw = String(b.name ?? '').trim();
      const name = raw ? cleanName(raw) : null;
      if (raw && !name) return reply.code(400).send({ error: 'nome_non_valido' });
      setSetting('group_name', name);
    }
    if (b.afkChannelId !== undefined) {
      if (b.afkChannelId && !getDb().prepare('SELECT 1 FROM channels WHERE id = ?').get(b.afkChannelId)) return bad(reply, 'Canale inesistente.');
      setSetting('afk_channel', b.afkChannelId || null);
    }
    if (b.afkTimeoutMin !== undefined) {
      const n = Math.round(Number(b.afkTimeoutMin));
      if (![1, 5, 15, 30, 60].includes(n)) return bad(reply, 'Tempo non valido.');
      setSetting('afk_timeout', String(n));
    }
    announceGroup();
    return groupInfo();
  });

  /** salva un'immagine caricata (qualsiasi formato → WebP 256×256) e ne restituisce l'hash */
  async function saveImage(body: unknown): Promise<string> {
    if (!Buffer.isBuffer(body) || body.length < 50) throw new MediaError('immagine_non_valida', 'Immagine mancante.');
    const { hash, data } = await convertAvatar(body);
    const dest = path.join(config.avatarsDir, `${hash}.webp`);
    if (!fs.existsSync(dest)) fs.writeFileSync(dest, data);
    return hash;
  }

  app.register(async (scope) => {
    scope.addContentTypeParser(/^image\//, { parseAs: 'buffer', bodyLimit: 8 * 1024 * 1024 }, (_r, body, done) => done(null, body));
    const opts = { bodyLimit: 8 * 1024 * 1024, config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } };

    scope.put('/api/admin/group/icon', opts, async (req, reply) => {
      if (!need(req, 'server')) return deny(reply);
      try {
        setSetting('group_icon', await saveImage(req.body));
      } catch (e) {
        if (e instanceof MediaError) return reply.code(400).send({ error: e.code, message: e.message });
        throw e;
      }
      announceGroup();
      return groupInfo();
    });

    scope.put<{ Params: { id: string } }>('/api/admin/channels/:id/icon', opts, async (req, reply) => {
      if (!need(req, 'channels')) return deny(reply);
      if (!getDb().prepare('SELECT 1 FROM channels WHERE id = ?').get(req.params.id)) return reply.code(404).send({ error: 'non_trovato' });
      try {
        getDb().prepare('UPDATE channels SET icon = ? WHERE id = ?').run(await saveImage(req.body), req.params.id);
      } catch (e) {
        if (e instanceof MediaError) return reply.code(400).send({ error: e.code, message: e.message });
        throw e;
      }
      announceChannels();
      return listChannels(req.user!.id);
    });
  });

  app.delete('/api/admin/group/icon', async (req, reply) => {
    if (!need(req, 'server')) return deny(reply);
    setSetting('group_icon', null);
    announceGroup();
    return groupInfo();
  });

  app.delete<{ Params: { id: string } }>('/api/admin/channels/:id/icon', async (req, reply) => {
    if (!need(req, 'channels')) return deny(reply);
    getDb().prepare('UPDATE channels SET icon = NULL WHERE id = ?').run(req.params.id);
    announceChannels();
    return listChannels(req.user!.id);
  });
}
