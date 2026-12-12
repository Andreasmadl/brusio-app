import type { FastifyInstance } from 'fastify';
import type { ServerEvent, TokenResponse, UserStatus } from '@brusio/shared';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { consumeLoginCode, createSession, destroySession, requireUser, sessionUser, toMe } from '../auth.js';
import { kickUser, listChannels, makeToken, makeViewerToken, presence, userSessions, webhookReceiver, groupInfo } from '../livekit/index.js';
import { bus } from '../bus.js';
import { allRoles, channelPerms } from '../perms.js';
import { announceOnline, connected, onlineMap, setAutoIdle } from '../online.js';
import { announceChannels } from './admin.js';

export async function apiRoutes(app: FastifyInstance) {
  app.get('/api/health', async () => ({ ok: true }));

  // ── accesso ──────────────────────────────────────────────────────────────
  app.post<{ Body: { code?: string } }>(
    '/api/auth/code',
    { config: { rateLimit: { max: 8, timeWindow: '10 minutes' } } },
    async (req, reply) => {
      const code = String(req.body?.code ?? '');
      if (code.length < 6 || code.length > 40) return reply.code(400).send({ error: 'codice_non_valido' });
      const userId = consumeLoginCode(code);
      if (!userId) return reply.code(401).send({ error: 'codice_non_valido' });
      createSession(reply, userId, req.headers['user-agent']);
      const u = getDb().prepare('SELECT * FROM users WHERE id = ?').get(userId) as Parameters<typeof toMe>[0];
      return toMe(u);
    },
  );

  app.post('/api/auth/logout', async (req, reply) => {
    destroySession(req, reply);
    return { ok: true };
  });

  app.get('/api/me', async (req, reply) => {
    const me = sessionUser(req, reply);
    if (!me) return reply.code(401).send({ error: 'non_autenticato' });
    return me;
  });

  // ── diagnostica: i client segnalano problemi (es. collegamento diretto non riuscito) nel log del server ──
  app.post<{ Body: { msg?: string } }>(
    '/api/diag',
    { preHandler: requireUser, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req) => {
      const msg = String(req.body?.msg ?? '').slice(0, 600);
      req.log.warn({ diag: msg, user: req.user?.username, ua: req.headers['user-agent'] }, 'diagnostica dal client');
      return { ok: true };
    },
  );

  // ── canali ───────────────────────────────────────────────────────────────
  app.get('/api/channels', { preHandler: requireUser }, async (req) => listChannels(req.user!.id));
  app.get('/api/group', { preHandler: requireUser }, async () => groupInfo());
  app.get('/api/roles', { preHandler: requireUser }, async () => allRoles());

  // stato del canale vocale (es. «Partita a Valorant»): chi ha il permesso in quel canale
  app.put<{ Params: { id: string }; Body: { status?: string | null } }>(
    '/api/channels/:id/status',
    { preHandler: requireUser, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const ch = getDb().prepare('SELECT id FROM channels WHERE id = ?').get(req.params.id);
      if (!ch) return reply.code(404).send({ error: 'canale_inesistente' });
      if (!channelPerms(req.user!.id, req.params.id).setStatus) return reply.code(403).send({ error: 'non_permesso' });
      const status = String(req.body?.status ?? '').trim().slice(0, 60) || null;
      getDb().prepare('UPDATE channels SET status = ? WHERE id = ?').run(status, req.params.id);
      announceChannels();
      return { ok: true };
    },
  );

  // il mio stato (online, inattivo, non disturbare, invisibile) e lo stato personalizzato
  app.put<{ Body: { status?: UserStatus; customStatus?: string | null; customEmoji?: string | null } }>(
    '/api/me/status',
    { preHandler: requireUser },
    async (req, reply) => {
      const b = req.body ?? {};
      const db = getDb();
      if (b.status !== undefined) {
        if (!['online', 'idle', 'dnd', 'invisible'].includes(b.status)) return reply.code(400).send({ error: 'stato_non_valido' });
        db.prepare('UPDATE users SET status = ? WHERE id = ?').run(b.status, req.user!.id);
      }
      if (b.customStatus !== undefined) {
        db.prepare('UPDATE users SET custom_status = ? WHERE id = ?').run(String(b.customStatus ?? '').trim().slice(0, 80) || null, req.user!.id);
      }
      if (b.customEmoji !== undefined) {
        db.prepare('UPDATE users SET custom_emoji = ? WHERE id = ?').run(String(b.customEmoji ?? '').trim().slice(0, 16) || null, req.user!.id);
      }
      announceOnline();
      bus.emit({ type: 'users' });
      return toMe(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as Parameters<typeof toMe>[0]);
    },
  );
  // inattivo in automatico (nessun movimento da qualche minuto)
  app.post<{ Body: { idle?: boolean } }>('/api/me/idle', { preHandler: requireUser }, async (req) => {
    setAutoIdle(req.user!.id, !!req.body?.idle);
    return { ok: true };
  });

  // Un utente = un dispositivo in voce. Se è già collegato da un ALTRO dispositivo: 409, e il client chiede
  // «usa questo dispositivo?»; con takeover=true il server lo toglie dall'altro. Stesso dispositivo: passa e basta.
  app.post<{ Params: { id: string }; Body: { deviceId?: string; takeover?: boolean } }>(
    '/api/channels/:id/token',
    { preHandler: requireUser, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const ch = getDb().prepare('SELECT id FROM channels WHERE id = ?').get(req.params.id);
      if (!ch) return reply.code(404).send({ error: 'canale_inesistente' });
      const me = req.user!;
      const perms = channelPerms(me.id, req.params.id);
      if (!perms.view || !perms.join) return reply.code(403).send({ error: 'non_permesso', message: 'Non puoi entrare in questo canale.' });
      // posti limitati: chi può spostare i membri entra comunque (come su Discord)
      const limit = (getDb().prepare('SELECT user_limit FROM channels WHERE id = ?').get(req.params.id) as { user_limit: number }).user_limit;
      const inside = (presence.snapshot[req.params.id] ?? []).filter((m) => m.userId !== me.id).length;
      if (limit > 0 && inside >= limit && !perms.moveMembers)
        return reply.code(403).send({ error: 'canale_pieno', message: `Il canale è pieno (${limit} posti).` });
      const deviceId = String(req.body?.deviceId ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'sconosciuto';
      const sessions = await userSessions(me.id).catch((e: unknown) => {
        req.log.warn({ err: e }, "controllo dispositivi fallito");
        return [];
      });
      const other = sessions.find((s) => s.deviceId !== deviceId);
      if (other && !req.body?.takeover) return reply.code(409).send({ error: 'gia_connesso', channelId: other.channelId });
      if (sessions.length) await kickUser(me.id, false); // un eventuale secondo dispositivo «solo stream» resta
      const res: TokenResponse = { token: await makeToken(me, req.params.id, deviceId), url: config.livekitPublicUrl };
      return res;
    },
  );

  // secondo dispositivo «solo stream»: serve essere già in voce in quel canale
  app.post<{ Params: { id: string }; Body: { deviceId?: string } }>(
    '/api/channels/:id/viewer',
    { preHandler: requireUser, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const me = req.user!;
      const perms = channelPerms(me.id, req.params.id);
      if (!perms.view || !perms.watch) return reply.code(403).send({ error: 'non_permesso', message: 'Non puoi guardare gli stream in questo canale.' });
      const deviceId = String(req.body?.deviceId ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'sconosciuto';
      const sessions = await userSessions(me.id);
      if (!sessions.some((s) => s.channelId === req.params.id))
        return reply.code(409).send({ error: 'non_in_voce', message: 'Prima entra nel canale con l’altro dispositivo.' });
      const res: TokenResponse = { token: await makeViewerToken(me, req.params.id, deviceId), url: config.livekitPublicUrl };
      return res;
    },
  );

  // ── eventi in tempo reale (SSE) ──────────────────────────────────────────
  app.get('/api/events', { preHandler: requireUser }, (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const userId = req.user!.id;
    const write = (ev: ServerEvent) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
    // canali e presenze: solo quelli che questa persona può vedere (canali privati)
    const visible = () => new Set(listChannels(userId).map((c) => c.id));
    const sendPresence = (p: typeof presence.snapshot) => {
      const v = visible();
      write({ type: 'presence', presence: Object.fromEntries(Object.entries(p).filter(([ch]) => v.has(ch))) });
    };
    const send = (ev: ServerEvent) => {
      if (ev.type === 'channels') {
        write({ type: 'channels', channels: listChannels(userId) });
        sendPresence(presence.snapshot);
      } else write(ev);
    };
    send({ type: 'channels', channels: [] });
    write({ type: 'online', online: onlineMap() });
    const off = presence.subscribe(sendPresence);
    const offBus = bus.on(send);
    const offline = connected(userId);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.raw.on('close', () => {
      clearInterval(ping);
      off();
      offBus();
      offline();
    });
  });

  // ── webhook di LiveKit (arriva direttamente dall'host, firmata) ──────────
  app.addContentTypeParser('application/webhook+json', { parseAs: 'string' }, (_req, body, done) => done(null, body));
  app.post('/api/livekit/webhook', { config: { rateLimit: false } }, async (req, reply) => {
    try {
      const ev = await webhookReceiver.receive(req.body as string, req.headers.authorization);
      if (ev.room?.name) presence.touch(ev.room.name);
      return { ok: true };
    } catch {
      return reply.code(401).send({ error: 'firma_non_valida' });
    }
  });
}
