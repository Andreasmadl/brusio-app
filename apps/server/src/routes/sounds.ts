import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { DataPacket_Kind } from 'livekit-server-sdk';
import { DATA_TOPIC, LIMITS, SOUND_VOLUME, type DataMessage, type PublicUser, type Sound } from '@brusio/shared';
import { config } from '../config.js';
import { getDb, now } from '../db/index.js';
import { requireUser } from '../auth.js';
import { basePerms, channelPerms, ownerId, userRoleIds } from '../perms.js';
import { bus } from '../bus.js';
import { roomName, roomService } from '../livekit/index.js';
import { convertSound, MediaError } from '../media/convert.js';
import { newId } from '../util.js';

interface SoundRow {
  id: string;
  name: string;
  emoji: string | null;
  owner_id: string;
  owner_name: string;
  duration_ms: number;
  file_hash: string;
  volume: number;
}

const toSound = (r: SoundRow): Sound => ({
  id: r.id,
  name: r.name,
  emoji: r.emoji,
  ownerId: r.owner_id,
  ownerName: r.owner_name,
  durationMs: r.duration_ms,
  file: `${r.file_hash}.ogg`,
  volume: r.volume,
});

const SOUND_SELECT = `SELECT s.id, s.name, s.emoji, s.owner_id, u.display_name AS owner_name, s.duration_ms, s.file_hash, s.volume
  FROM sounds s JOIN users u ON u.id = s.owner_id WHERE s.deleted_at IS NULL`;

function getSound(id: string): SoundRow | undefined {
  return getDb().prepare(`${SOUND_SELECT} AND s.id = ?`).get(id) as SoundRow | undefined;
}

// una conversione alla volta (ffmpeg è pesante e i caricamenti sono rari)
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
}


/** fine dell'attesa di ogni persona: il suono precedente deve essere finito (almeno 3 s) */
const busyUntil = new Map<string, number>();

/** attesa rimasta in ms (0 = può suonare); se può, registra il suono che dura durationMs */
function checkCooldown(userId: string, durationMs: number): number {
  const t = now();
  const until = busyUntil.get(userId) ?? 0;
  if (until > t) return until - t;
  busyUntil.set(userId, t + cooldownFor(userId, durationMs));
  return 0;
}
/** attesa del gruppo (0 = si spamma a volontà); se c'è, dura almeno quanto il suono */
const cooldownFor = (userId: string, durationMs: number) => {
  const sec = basePerms(userId).cooldownSec;
  return sec > 0 ? Math.max(sec * 1000, durationMs) : 0;
};

const cleanName = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 32);
const cleanEmoji = (s: unknown) => {
  const e = String(s ?? '').trim();
  // un solo "grafema" (emoji anche composta), niente testo lungo
  const seg = [...new Intl.Segmenter('it', { granularity: 'grapheme' }).segment(e)];
  return seg.length === 1 && e.length <= 16 ? e : null;
};

/** volume del singolo suono; se manca o non è un numero resta quello che c'era */
const cleanVolume = (v: unknown, old = 1) => {
  const n = v === undefined || v === null || v === '' ? NaN : Number(v);
  return Number.isFinite(n) ? Math.round(Math.min(SOUND_VOLUME.max, Math.max(SOUND_VOLUME.min, n)) * 100) / 100 : old;
};

export async function soundRoutes(app: FastifyInstance) {
  fs.mkdirSync(config.soundsDir, { recursive: true });

  app.get('/api/sounds', { preHandler: requireUser }, async () =>
    (getDb().prepare(`${SOUND_SELECT} ORDER BY s.created_at`).all() as SoundRow[]).map(toSound),
  );

  // file dei suoni: il nome è l'hash del contenuto → cache per sempre
  app.get<{ Params: { file: string } }>('/sounds/:file', { preHandler: requireUser }, async (req, reply) => {
    const m = /^([a-f0-9]{64})\.ogg$/.exec(req.params.file);
    if (!m) return reply.code(404).send({ error: 'non_trovato' });
    const file = path.join(config.soundsDir, `${m[1]}.ogg`);
    if (!fs.existsSync(file)) return reply.code(404).send({ error: 'non_trovato' });
    reply.header('Cache-Control', 'private, max-age=31536000, immutable');
    reply.type('audio/ogg');
    return fs.createReadStream(file);
  });

  // caricamento: corpo = file grezzo, nome ed emoji nella query
  app.addContentTypeParser(/^(audio|video)\/.+|^application\/octet-stream$/, { parseAs: 'buffer', bodyLimit: LIMITS.uploadMaxBytes }, (_r, body, done) =>
    done(null, body),
  );
  app.post<{ Querystring: { name?: string; emoji?: string; volume?: string } }>(
    '/api/sounds',
    { preHandler: requireUser, bodyLimit: LIMITS.uploadMaxBytes, config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } },
    async (req, reply) => {
      const me = req.user!;
      const p = basePerms(me.id);
      if (!p.upload) return reply.code(403).send({ error: 'non_permesso', message: 'Non hai il permesso di caricare suoni.' });
      const name = cleanName(req.query.name);
      if (!name) return reply.code(400).send({ error: 'nome_mancante', message: 'Dai un nome al suono' });
      const body = req.body as Buffer | undefined;
      if (!Buffer.isBuffer(body) || body.length < 100) return reply.code(400).send({ error: 'file_mancante', message: 'Nessun file' });
      const db = getDb();
      const count = (db.prepare('SELECT COUNT(*) AS n FROM sounds WHERE owner_id = ? AND deleted_at IS NULL').get(me.id) as { n: number }).n;
      if (count >= p.maxSounds)
        return reply.code(400).send({ error: 'troppi_suoni', message: `Puoi avere al massimo ${p.maxSounds} suoni` });

      try {
        const c = await serial(() => convertSound(body, LIMITS.boardMaxMs));
        const file = path.join(config.soundsDir, `${c.hash}.ogg`);
        if (!fs.existsSync(file)) fs.writeFileSync(file, c.buffer);
        const id = newId(8);
        db.prepare(
          'INSERT INTO sounds (id, owner_id, name, emoji, file_hash, duration_ms, size_bytes, created_at, volume) VALUES (?,?,?,?,?,?,?,?,?)',
        ).run(id, me.id, name, cleanEmoji(req.query.emoji), c.hash, c.durationMs, c.buffer.length, now(), cleanVolume(req.query.volume));
        bus.emit({ type: 'sounds' });
        return toSound(getSound(id)!);
      } catch (e) {
        if (e instanceof MediaError) return reply.code(400).send({ error: e.code, message: e.message });
        req.log.error(e);
        return reply.code(500).send({ error: 'conversione', message: 'Conversione non riuscita' });
      }
    },
  );

  // modifica (nome, emoji, volume): solo chi ha «Gestire i suoni» (admin e moderatori)
  app.put<{ Params: { id: string }; Body: { name?: string; emoji?: string | null; volume?: number } }>('/api/sounds/:id', { preHandler: requireUser }, async (req, reply) => {
    const s = getSound(req.params.id);
    if (!s) return reply.code(404).send({ error: 'non_trovato' });
    if (!basePerms(req.user!.id).deleteAny) return reply.code(403).send({ error: 'non_permesso', message: 'Solo chi gestisce i suoni può modificarli.' });
    const db = getDb();
    if (req.body?.name !== undefined) {
      const name = cleanName(req.body.name);
      if (!name) return reply.code(400).send({ error: 'nome_mancante', message: 'Dai un nome al suono' });
      db.prepare('UPDATE sounds SET name = ? WHERE id = ?').run(name, s.id);
    }
    if (req.body?.emoji !== undefined) db.prepare('UPDATE sounds SET emoji = ? WHERE id = ?').run(cleanEmoji(req.body.emoji), s.id);
    if (req.body?.volume !== undefined) db.prepare('UPDATE sounds SET volume = ? WHERE id = ?').run(cleanVolume(req.body.volume, s.volume), s.id);
    bus.emit({ type: 'sounds' });
    return toSound(getSound(s.id)!);
  });

  // modifica dell'audio (taglio o file nuovo), con nome ed emoji nella stessa richiesta: solo chi ha «Gestire i suoni»
  app.put<{ Params: { id: string }; Querystring: { name?: string; emoji?: string; volume?: string } }>(
    '/api/sounds/:id/audio',
    {
      // il permesso si controlla prima di ricevere il file
      onRequest: async (req, reply) => {
        await requireUser(req, reply);
        if (reply.sent) return;
        if (!basePerms(req.user!.id).deleteAny) return reply.code(403).send({ error: 'non_permesso', message: 'Solo chi gestisce i suoni può modificarli.' });
      },
      bodyLimit: LIMITS.uploadMaxBytes,
      config: { rateLimit: { max: 40, timeWindow: '10 minutes' } },
    },
    async (req, reply) => {
      const s = getSound(req.params.id);
      if (!s) return reply.code(404).send({ error: 'non_trovato' });
      const name = cleanName(req.query.name);
      if (!name) return reply.code(400).send({ error: 'nome_mancante', message: 'Dai un nome al suono' });
      const body = req.body as Buffer | undefined;
      if (!Buffer.isBuffer(body) || body.length < 100) return reply.code(400).send({ error: 'file_mancante', message: 'Nessun file' });
      const db = getDb();
      try {
        const c = await serial(() => convertSound(body, LIMITS.boardMaxMs));
        if (c.durationMs > LIMITS.entryMaxMs + 60) {
          const used = db
            .prepare('SELECT display_name FROM users WHERE entry_sound_id = ? OR exit_sound_id = ? ORDER BY display_name')
            .all(s.id, s.id) as { display_name: string }[];
          if (used.length)
            return reply.code(400).send({
              error: 'troppo_lungo',
              message: `È il suono d'ingresso o d'uscita di ${used.map((u) => u.display_name).join(', ')}: tienilo entro ${LIMITS.entryMaxMs / 1000} secondi.`,
            });
        }
        const file = path.join(config.soundsDir, `${c.hash}.ogg`);
        if (!fs.existsSync(file)) fs.writeFileSync(file, c.buffer);
        // il file vecchio resta sul disco, come per l'eliminazione
        const done = db
          .prepare('UPDATE sounds SET name = ?, emoji = ?, file_hash = ?, duration_ms = ?, size_bytes = ?, volume = ? WHERE id = ? AND deleted_at IS NULL')
          .run(name, cleanEmoji(req.query.emoji), c.hash, c.durationMs, c.buffer.length, cleanVolume(req.query.volume, s.volume), s.id);
        if (!done.changes) return reply.code(404).send({ error: 'non_trovato' });
        req.log.info({ sound: s.id, by: req.user!.username, da: s.file_hash, a: c.hash }, 'suono modificato');
        bus.emit({ type: 'sounds' });
        return toSound(getSound(s.id)!);
      } catch (e) {
        if (e instanceof MediaError) return reply.code(400).send({ error: e.code, message: e.message });
        req.log.error(e);
        return reply.code(500).send({ error: 'conversione', message: 'Conversione non riuscita' });
      }
    },
  );

  // eliminazione: solo chi ha «Gestire i suoni» (admin e moderatori)
  app.delete<{ Params: { id: string } }>('/api/sounds/:id', { preHandler: requireUser }, async (req, reply) => {
    const s = getSound(req.params.id);
    if (!s) return reply.code(404).send({ error: 'non_trovato' });
    if (!basePerms(req.user!.id).deleteAny) return reply.code(403).send({ error: 'non_permesso', message: 'Solo chi gestisce i suoni può eliminarli.' });
    const db = getDb();
    db.transaction(() => {
      db.prepare('UPDATE sounds SET deleted_at = ? WHERE id = ?').run(now(), s.id);
      db.prepare('UPDATE users SET entry_sound_id = NULL WHERE entry_sound_id = ?').run(s.id);
      db.prepare('UPDATE users SET exit_sound_id = NULL WHERE exit_sound_id = ?').run(s.id);
    })();
    // il file resta: altri suoni possono avere lo stesso contenuto; la pulizia la fa il backup/manutenzione
    bus.emit({ type: 'sounds' });
    bus.emit({ type: 'users' });
    return { ok: true };
  });

  // profili pubblici (servono per i suoni d'ingresso/uscita degli altri)
  app.get('/api/users', { preHandler: requireUser }, async () =>
    (
      getDb()
        .prepare('SELECT * FROM users WHERE disabled_at IS NULL ORDER BY display_name COLLATE NOCASE')
        .all() as {
        id: string;
        username: string;
        display_name: string;
        entry_sound_id: string | null;
        exit_sound_id: string | null;
        avatar: string | null;
        bio: string | null;
        pronouns: string | null;
        banner_color: string | null;
        custom_status: string | null;
        custom_emoji: string | null;
        created_at: number;
      }[]
    ).map(
      (u): PublicUser => ({
        id: u.id,
        username: u.username,
        displayName: u.display_name,
        roles: userRoleIds(u.id),
        isOwner: u.id === ownerId(),
        // senza il permesso il suono d'ingresso non parte (resta salvato se glielo ridanno)
        entrySoundId: basePerms(u.id).entrySound ? u.entry_sound_id : null,
        exitSoundId: basePerms(u.id).entrySound ? u.exit_sound_id : null,
        avatar: u.avatar ? `${u.avatar}.webp` : null,
        bio: u.bio,
        pronouns: u.pronouns,
        bannerColor: u.banner_color,
        customStatus: u.custom_status,
        customEmoji: u.custom_emoji,
        createdAt: u.created_at,
      }),
    ),
  );

  // il mio suono d'ingresso/uscita (null = nessuno)
  app.put<{ Body: { entrySoundId?: string | null; exitSoundId?: string | null } }>(
    '/api/me/sounds',
    { preHandler: requireUser },
    async (req, reply) => {
      const db = getDb();
      if (!basePerms(req.user!.id).entrySound)
        return reply.code(403).send({ error: 'non_permesso', message: "Non hai il permesso di avere un suono d'ingresso." });
      for (const key of ['entrySoundId', 'exitSoundId'] as const) {
        if (!(key in (req.body ?? {}))) continue;
        const id = req.body[key] ?? null;
        if (id) {
          const s = getSound(id);
          if (!s) return reply.code(404).send({ error: 'non_trovato' });
          if (s.duration_ms > LIMITS.entryMaxMs + 60)
            return reply.code(400).send({ error: 'troppo_lungo', message: `Per l'ingresso massimo ${LIMITS.entryMaxMs / 1000} s` });
        }
        const col = key === 'entrySoundId' ? 'entry_sound_id' : 'exit_sound_id';
        db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).run(id, req.user!.id);
      }
      bus.emit({ type: 'users' });
      return { ok: true };
    },
  );

  // suona per tutti nel canale: controllo cooldown qui, poi messaggio sul data channel di LiveKit
  app.post<{ Params: { id: string }; Body: { soundId?: string } }>(
    '/api/channels/:id/play',
    // solo un freno contro script impazziti (10 al secondo), non contro lo spam delle persone
    { preHandler: requireUser, config: { rateLimit: { max: 600, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const me = req.user!;
      const s = getSound(String(req.body?.soundId ?? ''));
      if (!s) return reply.code(404).send({ error: 'non_trovato' });
      const room = roomName(req.params.id);
      try {
        await roomService.getParticipant(room, me.id);
      } catch {
        return reply.code(403).send({ error: 'non_nel_canale', message: 'Entra nel canale per suonare' });
      }
      if (!channelPerms(me.id, req.params.id).play) return reply.code(403).send({ error: 'non_permesso', message: 'Non puoi usare la soundboard qui.' });
      const wait = checkCooldown(me.id, s.duration_ms);
      if (wait > 0) return reply.code(429).send({ error: 'cooldown', retryAfterMs: wait });
      const msg: DataMessage = { t: 'sound', soundId: s.id, file: `${s.file_hash}.ogg`, by: me.id, byName: me.displayName, name: s.name, volume: s.volume };
      await roomService.sendData(room, new TextEncoder().encode(JSON.stringify(msg)), DataPacket_Kind.RELIABLE, { topic: DATA_TOPIC });
      return { ok: true, cooldownMs: cooldownFor(me.id, s.duration_ms) };
    },
  );
}
