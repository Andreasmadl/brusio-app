// Pannello di gestione: inviti, persone, canali, permessi, moderazione. Ogni rotta controlla il suo permesso.
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  canModerate,
  GROUPS,
  LOWER_GROUPS,
  type AdminInvite,
  type AdminUser,
  type CreatedInvite,
  type PermKey,
  type Role,
} from '@brusio/shared';
import { config } from '../config.js';
import { getDb, now } from '../db/index.js';
import { createLoginCode, requireUser } from '../auth.js';
import { groupInfo, kickUser, listChannels, refreshVoicePerms, roomName, roomService, sendTo, silenced, userSessions } from '../livekit/index.js';
import { allPerms, permsOf, resetPerms, setPerm } from '../perms.js';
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
  grp: Role;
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
  group: r.grp,
  joined: r.joined ? r.joined.split('\u0001') : [],
  note: r.note,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  maxUses: r.max_uses,
  uses: r.uses,
  revoked: !!r.revoked_at,
  createdBy: r.created_by_name,
});

const announceChannels = () => bus.emit({ type: 'channels', channels: listChannels() });

const groupOf = (id: string) =>
  (getDb().prepare('SELECT grp FROM users WHERE id = ?').get(id) as { grp: Role } | undefined)?.grp ?? null;

/** permessi aggiornati in voce per tutti i membri di un gruppo (dopo una modifica alla tabella) */
async function refreshGroupVoice(g: Role) {
  const ids = (getDb().prepare('SELECT id FROM users WHERE grp = ? AND disabled_at IS NULL').all(g) as { id: string }[]).map((r) => r.id);
  for (const id of ids) await refreshVoicePerms(id, g).catch(() => {});
}

export async function adminRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireUser);
  /** 403 se manca il permesso (o, con key 'admin', se non sono admin) */
  const need = (req: { user?: { role: Role } }, key: PermKey | 'admin') =>
    key === 'admin' ? req.user?.role === 'admin' : !!req.user && permsOf(req.user.role)[key];
  const deny = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }) =>
    reply.code(403).send({ error: 'non_permesso', message: 'Il tuo gruppo non può farlo.' });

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
  app.post<{ Body: { kind?: 'personale' | 'gruppo'; group?: Role; hours?: number; maxUses?: number; note?: string } }>('/api/admin/invites', async (req, reply) => {
    if (!need(req, 'invites')) return deny(reply);
    // gruppo d'ingresso: un moderatore solo amici/ospiti/indesiderati; l'admin anche moderatori
    const group = (req.body?.group ?? 'amici') as Role;
    const allowed: Role[] = req.user!.role === 'admin' ? ['moderatore', ...LOWER_GROUPS] : LOWER_GROUPS;
    if (!allowed.includes(group)) return reply.code(400).send({ error: 'gruppo_non_valido' });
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
      .prepare('INSERT INTO invites (id, token_hash, created_by, expires_at, max_uses, note, created_at, kind, grp) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, sha256(token), req.user!.id, t + hours * HOUR, maxUses, note, t, kind, group);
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
    if (!need(req, 'users') && !need(req, 'moderate')) return deny(reply);
    const rows = getDb()
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.grp, u.created_at, u.disabled_at, u.pin_hash IS NOT NULL AS has_pin,
                (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkeys,
                (SELECT MAX(last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen
           FROM users u ORDER BY u.disabled_at IS NOT NULL, u.display_name COLLATE NOCASE`,
      )
      .all() as {
      id: string;
      username: string;
      display_name: string;
      grp: Role;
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
        role: r.grp,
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
    if (!need(req, 'admin')) return deny(reply);
    const u = getDb().prepare('SELECT id FROM users WHERE id = ? AND disabled_at IS NULL').get(req.params.id);
    if (!u) return reply.code(404).send({ error: 'non_trovato' });
    return { code: createLoginCode(req.params.id) };
  });

  /** il PIN di una persona (PIN dimenticato): lo cancella, ne sceglierà uno nuovo dopo un codice di riserva */
  app.delete<{ Params: { id: string } }>('/api/admin/users/:id/pin', async (req, reply) => {
    if (!need(req, 'admin')) return deny(reply);
    const r = getDb().prepare('UPDATE users SET pin_hash = NULL, pin_failed = 0, pin_locked_until = NULL WHERE id = ?').run(req.params.id);
    if (!r.changes) return reply.code(404).send({ error: 'non_trovato' });
    bus.emit({ type: 'perms' });
    return { ok: true };
  });

  app.put<{ Params: { id: string }; Body: { role?: Role; disabled?: boolean; displayName?: string } }>(
    '/api/admin/users/:id',
    async (req, reply) => {
      const db = getDb();
      const id = req.params.id;
      const u = db.prepare('SELECT id, grp FROM users WHERE id = ?').get(id) as { id: string; grp: Role } | undefined;
      if (!u) return reply.code(404).send({ error: 'non_trovato' });
      const b = req.body ?? {};
      const me = req.user!;
      if (id === me.id && ((b.role && b.role !== me.role) || b.disabled))
        return reply.code(400).send({ error: 'non_su_te_stesso', message: 'Non puoi cambiare il tuo gruppo o bloccare te stesso.' });
      // nome e blocco: solo admin. Gruppo: chi ha «users», e solo tra gruppi sotto di lui
      if ((b.displayName !== undefined || b.disabled !== undefined) && !need(req, 'admin')) return deny(reply);
      if (b.role !== undefined) {
        if (!GROUPS.includes(b.role)) return reply.code(400).send({ error: 'gruppo_non_valido' });
        if (!need(req, 'users') || !canModerate(me.role, u.grp) || !canModerate(me.role, b.role)) return deny(reply);
      }
      if (b.displayName !== undefined) {
        const n = cleanName(b.displayName);
        if (!n) return reply.code(400).send({ error: 'nome_non_valido' });
        db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(n, id);
      }
      if (b.role && b.role !== u.grp) {
        db.prepare('UPDATE users SET grp = ?, role = ? WHERE id = ?').run(b.role, b.role === 'admin' ? 'admin' : 'member', id);
        await refreshVoicePerms(id, b.role).catch(() => {});
        bus.emit({ type: 'perms' });
      }
      if (b.disabled === true) {
        db.prepare('UPDATE users SET disabled_at = ? WHERE id = ? AND disabled_at IS NULL').run(now(), id);
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
        await kickUser(id).catch(() => {});
      } else if (b.disabled === false) {
        db.prepare('UPDATE users SET disabled_at = NULL WHERE id = ?').run(id);
      }
      bus.emit({ type: 'users' });
      return { ok: true };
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
    return listChannels();
  });

  app.put<{ Params: { id: string }; Body: { name?: string; move?: 'up' | 'down' } }>('/api/admin/channels/:id', async (req, reply) => {
    if (!need(req, 'channels')) return deny(reply);
    const db = getDb();
    const list = listChannels();
    const idx = list.findIndex((c) => c.id === req.params.id);
    if (idx < 0) return reply.code(404).send({ error: 'non_trovato' });
    if (req.body?.name !== undefined) {
      const name = cleanName(req.body.name);
      if (!name) return reply.code(400).send({ error: 'nome_non_valido' });
      db.prepare('UPDATE channels SET name = ? WHERE id = ?').run(name, req.params.id);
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
    return listChannels();
  });

  app.delete<{ Params: { id: string } }>('/api/admin/channels/:id', async (req, reply) => {
    if (!need(req, 'channels')) return deny(reply);
    const db = getDb();
    if ((db.prepare('SELECT COUNT(*) AS n FROM channels').get() as { n: number }).n <= 1)
      return reply.code(400).send({ error: 'ultimo_canale', message: 'Deve restare almeno un canale.' });
    const r = db.prepare('DELETE FROM channels WHERE id = ?').run(req.params.id);
    if (!r.changes) return reply.code(404).send({ error: 'non_trovato' });
    await roomService.deleteRoom(`ch_${req.params.id}`).catch(() => {}); // chi c'era dentro viene scollegato
    announceChannels();
    return listChannels();
  });

  // ── permessi dei gruppi (solo admin) ─────────────────────────────────────
  app.get('/api/admin/permissions', async (req, reply) => (need(req, 'admin') ? allPerms() : deny(reply)));

  app.put<{ Body: { group?: Role; key?: PermKey; value?: unknown } }>('/api/admin/permissions', async (req, reply) => {
    if (!need(req, 'admin')) return deny(reply);
    const { group, key, value } = req.body ?? {};
    const err = setPerm(group as Role, key as PermKey, value);
    if (err) return reply.code(400).send({ error: 'non_valido', message: err });
    await refreshGroupVoice(group as Role);
    bus.emit({ type: 'perms' });
    return allPerms();
  });

  app.post<{ Body: { group?: Role } }>('/api/admin/permissions/reset', async (req, reply) => {
    const g = req.body?.group as Role;
    if (!need(req, 'admin')) return deny(reply);
    if (!GROUPS.includes(g) || g === 'admin') return reply.code(400).send({ error: 'gruppo_non_valido' });
    resetPerms(g);
    await refreshGroupVoice(g);
    bus.emit({ type: 'perms' });
    return allPerms();
  });

  // ── moderazione in voce: spostare, scollegare, silenziare ────────────────
  /** controlli comuni: permesso, bersaglio esistente, gruppo sotto di me, non me stesso */
  const target = (req: { user?: { id: string; role: Role }; params: { id: string } }) => {
    const me = req.user!;
    if (!permsOf(me.role).moderate) return { err: 403 as const };
    const g = groupOf(req.params.id);
    if (!g) return { err: 404 as const };
    if (req.params.id === me.id || !canModerate(me.role, g)) return { err: 403 as const };
    return { g };
  };

  app.post<{ Params: { id: string }; Body: { channelId?: string } }>('/api/mod/users/:id/move', async (req, reply) => {
    const t = target(req);
    if (t.err) return t.err === 404 ? reply.code(404).send({ error: 'non_trovato' }) : deny(reply);
    const channelId = String(req.body?.channelId ?? '');
    if (!listChannels().some((c) => c.id === channelId)) return reply.code(404).send({ error: 'canale_inesistente' });
    const sessions = await userSessions(req.params.id);
    if (!sessions.length) return reply.code(409).send({ error: 'non_in_voce', message: 'Non è in nessun canale.' });
    for (const s of sessions) {
      if (s.room === roomName(channelId)) continue;
      await sendTo(s.room, req.params.id, { t: 'move', channelId, byName: req.user!.displayName });
    }
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/mod/users/:id/kick', async (req, reply) => {
    const t = target(req);
    if (t.err) return t.err === 404 ? reply.code(404).send({ error: 'non_trovato' }) : deny(reply);
    const sessions = await userSessions(req.params.id);
    for (const s of sessions) await sendTo(s.room, req.params.id, { t: 'kick', byName: req.user!.displayName }).catch(() => {});
    await new Promise((r) => setTimeout(r, 300)); // il messaggio arriva prima della disconnessione
    await kickUser(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: { on?: boolean } }>('/api/mod/users/:id/silence', async (req, reply) => {
    const t = target(req);
    if (t.err) return t.err === 404 ? reply.code(404).send({ error: 'non_trovato' }) : deny(reply);
    if (req.body?.on === false) silenced.delete(req.params.id);
    else silenced.add(req.params.id);
    await refreshVoicePerms(req.params.id, t.g!);
    return { ok: true, silenced: silenced.has(req.params.id) };
  });

  // ── gruppo (nome e immagine) e immagini dei canali ───────────────────────
  const announceGroup = () => bus.emit({ type: 'group', group: groupInfo() });
  const setSetting = (k: string, v: string | null) =>
    getDb().prepare('INSERT INTO app_settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);

  app.put<{ Body: { name?: string } }>('/api/admin/group', async (req, reply) => {
    if (!need(req, 'admin')) return deny(reply);
    const raw = String(req.body?.name ?? '').trim();
    const name = raw ? cleanName(raw) : null;
    if (raw && !name) return reply.code(400).send({ error: 'nome_non_valido' });
    setSetting('group_name', name);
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
      if (!need(req, 'admin')) return deny(reply);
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
      if (!listChannels().some((c) => c.id === req.params.id)) return reply.code(404).send({ error: 'non_trovato' });
      try {
        getDb().prepare('UPDATE channels SET icon = ? WHERE id = ?').run(await saveImage(req.body), req.params.id);
      } catch (e) {
        if (e instanceof MediaError) return reply.code(400).send({ error: e.code, message: e.message });
        throw e;
      }
      announceChannels();
      return listChannels();
    });
  });

  app.delete('/api/admin/group/icon', async (req, reply) => {
    if (!need(req, 'admin')) return deny(reply);
    setSetting('group_icon', null);
    announceGroup();
    return groupInfo();
  });

  app.delete<{ Params: { id: string } }>('/api/admin/channels/:id/icon', async (req, reply) => {
    if (!need(req, 'channels')) return deny(reply);
    getDb().prepare('UPDATE channels SET icon = NULL WHERE id = ?').run(req.params.id);
    announceChannels();
    return listChannels();
  });
}
