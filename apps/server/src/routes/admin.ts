// Pannello admin: inviti, utenti, canali. Tutto dietro requireAdmin.
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { AdminInvite, AdminUser, CreatedInvite } from '@brusio/shared';
import { config } from '../config.js';
import { getDb, now } from '../db/index.js';
import { createLoginCode, requireAdmin } from '../auth.js';
import { kickUser, listChannels, roomService } from '../livekit/index.js';
import { newId, sha256 } from '../util.js';
import { bus } from '../bus.js';
import { cleanName } from './accounts.js';

const HOUR = 3_600_000;

interface InviteRow {
  id: string;
  kind: 'personale' | 'gruppo';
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

export async function adminRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAdmin);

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

  app.get('/api/admin/invites', async () => listInvites());

  // personale = 1 persona; gruppo = un link per tutta la compagnia (2-20 persone)
  app.post<{ Body: { kind?: 'personale' | 'gruppo'; hours?: number; maxUses?: number; note?: string } }>('/api/admin/invites', async (req, reply) => {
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
      .prepare('INSERT INTO invites (id, token_hash, created_by, expires_at, max_uses, note, created_at, kind) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, sha256(token), req.user!.id, t + hours * HOUR, maxUses, note, t, kind);
    const inv = listInvites().find((i) => i.id === id)!;
    const res: CreatedInvite = { ...inv, url: `${config.publicOrigin}/invito/${token}` };
    return res;
  });

  app.delete<{ Params: { id: string } }>('/api/admin/invites/:id', async (req, reply) => {
    const r = getDb().prepare('UPDATE invites SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now(), req.params.id);
    if (!r.changes) return reply.code(404).send({ error: 'non_trovato' });
    return { ok: true };
  });

  // ── utenti ───────────────────────────────────────────────────────────────
  app.get('/api/admin/users', async () => {
    const rows = getDb()
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.role, u.created_at, u.disabled_at,
                (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkeys,
                (SELECT MAX(last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen
           FROM users u ORDER BY u.disabled_at IS NOT NULL, u.display_name COLLATE NOCASE`,
      )
      .all() as {
      id: string;
      username: string;
      display_name: string;
      role: 'admin' | 'member';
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
        role: r.role,
        createdAt: r.created_at,
        disabled: !!r.disabled_at,
        passkeys: r.passkeys,
        lastSeenAt: r.last_seen,
      }),
    );
  });

  /** codice monouso di riserva (PC nuovo, passkey persa) */
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/code', async (req, reply) => {
    const u = getDb().prepare('SELECT id FROM users WHERE id = ? AND disabled_at IS NULL').get(req.params.id);
    if (!u) return reply.code(404).send({ error: 'non_trovato' });
    return { code: createLoginCode(req.params.id) };
  });

  app.put<{ Params: { id: string }; Body: { role?: 'admin' | 'member'; disabled?: boolean; displayName?: string } }>(
    '/api/admin/users/:id',
    async (req, reply) => {
      const db = getDb();
      const id = req.params.id;
      const u = db.prepare('SELECT id, role FROM users WHERE id = ?').get(id) as { id: string; role: string } | undefined;
      if (!u) return reply.code(404).send({ error: 'non_trovato' });
      const b = req.body ?? {};
      if (id === req.user!.id && (b.role === 'member' || b.disabled))
        return reply.code(400).send({ error: 'non_su_te_stesso', message: 'Non puoi togliere i permessi o bloccare te stesso.' });
      if (b.displayName !== undefined) {
        const n = cleanName(b.displayName);
        if (!n) return reply.code(400).send({ error: 'nome_non_valido' });
        db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(n, id);
      }
      if (b.role === 'admin' || b.role === 'member') db.prepare('UPDATE users SET role = ? WHERE id = ?').run(b.role, id);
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
    const db = getDb();
    if ((db.prepare('SELECT COUNT(*) AS n FROM channels').get() as { n: number }).n <= 1)
      return reply.code(400).send({ error: 'ultimo_canale', message: 'Deve restare almeno un canale.' });
    const r = db.prepare('DELETE FROM channels WHERE id = ?').run(req.params.id);
    if (!r.changes) return reply.code(404).send({ error: 'non_trovato' });
    await roomService.deleteRoom(`ch_${req.params.id}`).catch(() => {}); // chi c'era dentro viene scollegato
    announceChannels();
    return listChannels();
  });
}
