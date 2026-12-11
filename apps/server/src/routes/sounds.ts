import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { DataPacket_Kind } from 'livekit-server-sdk';
import { DATA_TOPIC, LIMITS, type DataMessage, type PublicUser, type Sound } from '@brusio/shared';
import { config } from '../config.js';
import { getDb, now } from '../db/index.js';
import { requireUser } from '../auth.js';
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
}

const toSound = (r: SoundRow): Sound => ({
  id: r.id,
  name: r.name,
  emoji: r.emoji,
  ownerId: r.owner_id,
  ownerName: r.owner_name,
  durationMs: r.duration_ms,
  file: `${r.file_hash}.ogg`,
});

const SOUND_SELECT = `SELECT s.id, s.name, s.emoji, s.owner_id, u.display_name AS owner_name, s.duration_ms, s.file_hash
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

// anti-spam in memoria: ultimo suono e suoni dell'ultimo minuto, per persona
const plays = new Map<string, number[]>();

/** fine dell'attesa di ogni persona: il suono precedente deve essere finito (almeno 3 s) */
const busyUntil = new Map<string, number>();

/** attesa rimasta in ms (0 = può suonare); se può, registra il suono che dura durationMs */
function checkCooldown(userId: string, durationMs: number): number {
  const t = now();
  const until = busyUntil.get(userId) ?? 0;
  if (until > t) return until - t;
  const list = (plays.get(userId) ?? []).filter((x) => t - x < 60_000);
  if (list.length >= LIMITS.perMinute) return 60_000 - (t - list[0]!);
  list.push(t);
  plays.set(userId, list);
  busyUntil.set(userId, t + cooldownFor(durationMs));
  return 0;
}
const cooldownFor = (durationMs: number) => Math.max(LIMITS.cooldownMs, durationMs);
/** attesa tra un suono e l'altro: SPENTA per ora (si spamma a volontà); poi la decideranno i permessi */
const COOLDOWN_ON = false;

const cleanName = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 32);
const cleanEmoji = (s: unknown) => {
  const e = String(s ?? '').trim();
  // un solo "grafema" (emoji anche composta), niente testo lungo
  const seg = [...new Intl.Segmenter('it', { granularity: 'grapheme' }).segment(e)];
  return seg.length === 1 && e.length <= 16 ? e : null;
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
  app.post<{ Querystring: { name?: string; emoji?: string } }>(
    '/api/sounds',
    { preHandler: requireUser, bodyLimit: LIMITS.uploadMaxBytes, config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } },
    async (req, reply) => {
      const me = req.user!;
      const name = cleanName(req.query.name);
      if (!name) return reply.code(400).send({ error: 'nome_mancante', message: 'Dai un nome al suono' });
      const body = req.body as Buffer | undefined;
      if (!Buffer.isBuffer(body) || body.length < 100) return reply.code(400).send({ error: 'file_mancante', message: 'Nessun file' });
      const db = getDb();
      const count = (db.prepare('SELECT COUNT(*) AS n FROM sounds WHERE owner_id = ? AND deleted_at IS NULL').get(me.id) as { n: number }).n;
      if (count >= LIMITS.soundsPerUser)
        return reply.code(400).send({ error: 'troppi_suoni', message: `Massimo ${LIMITS.soundsPerUser} suoni a testa` });

      try {
        const c = await serial(() => convertSound(body, LIMITS.boardMaxMs));
        const file = path.join(config.soundsDir, `${c.hash}.ogg`);
        if (!fs.existsSync(file)) fs.writeFileSync(file, c.buffer);
        const id = newId(8);
        db.prepare(
          'INSERT INTO sounds (id, owner_id, name, emoji, file_hash, duration_ms, size_bytes, created_at) VALUES (?,?,?,?,?,?,?,?)',
        ).run(id, me.id, name, cleanEmoji(req.query.emoji), c.hash, c.durationMs, c.buffer.length, now());
        bus.emit({ type: 'sounds' });
        return toSound(getSound(id)!);
      } catch (e) {
        if (e instanceof MediaError) return reply.code(400).send({ error: e.code, message: e.message });
        req.log.error(e);
        return reply.code(500).send({ error: 'conversione', message: 'Conversione non riuscita' });
      }
    },
  );

  // eliminazione: chi l'ha caricato o l'admin
  app.delete<{ Params: { id: string } }>('/api/sounds/:id', { preHandler: requireUser }, async (req, reply) => {
    const s = getSound(req.params.id);
    if (!s) return reply.code(404).send({ error: 'non_trovato' });
    if (s.owner_id !== req.user!.id && req.user!.role !== 'admin') return reply.code(403).send({ error: 'non_permesso' });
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
        .prepare('SELECT id, display_name, entry_sound_id, exit_sound_id, avatar FROM users WHERE disabled_at IS NULL ORDER BY display_name')
        .all() as { id: string; display_name: string; entry_sound_id: string | null; exit_sound_id: string | null; avatar: string | null }[]
    ).map(
      (u): PublicUser => ({
        id: u.id,
        displayName: u.display_name,
        entrySoundId: u.entry_sound_id,
        exitSoundId: u.exit_sound_id,
        avatar: u.avatar ? `${u.avatar}.webp` : null,
      }),
    ),
  );

  // il mio suono d'ingresso/uscita (null = nessuno)
  app.put<{ Body: { entrySoundId?: string | null; exitSoundId?: string | null } }>(
    '/api/me/sounds',
    { preHandler: requireUser },
    async (req, reply) => {
      const db = getDb();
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
      // per ora niente attesa (decisione di Andreas): tornerà con i permessi per gruppo
      const wait = COOLDOWN_ON ? checkCooldown(me.id, s.duration_ms) : 0;
      if (wait > 0) return reply.code(429).send({ error: 'cooldown', retryAfterMs: wait });
      const msg: DataMessage = { t: 'sound', soundId: s.id, file: `${s.file_hash}.ogg`, by: me.id, byName: me.displayName, name: s.name };
      await roomService.sendData(room, new TextEncoder().encode(JSON.stringify(msg)), DataPacket_Kind.RELIABLE, { topic: DATA_TOPIC });
      return { ok: true, cooldownMs: COOLDOWN_ON ? cooldownFor(s.duration_ms) : 0 };
    },
  );
}
