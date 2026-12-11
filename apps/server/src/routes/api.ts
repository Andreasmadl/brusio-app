import type { FastifyInstance } from 'fastify';
import type { ServerEvent, TokenResponse } from '@brusio/shared';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { consumeLoginCode, createSession, destroySession, requireUser, sessionUser, toMe } from '../auth.js';
import { kickUser, listChannels, makeToken, presence, userSessions, webhookReceiver, groupInfo } from '../livekit/index.js';
import { bus } from '../bus.js';
import { permsOf } from '../perms.js';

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
  app.get('/api/channels', { preHandler: requireUser }, async () => listChannels());
  app.get('/api/group', { preHandler: requireUser }, async () => groupInfo());

  // Un utente = un dispositivo in voce. Se è già collegato da un ALTRO dispositivo: 409, e il client chiede
  // «usa questo dispositivo?»; con takeover=true il server lo toglie dall'altro. Stesso dispositivo: passa e basta.
  app.post<{ Params: { id: string }; Body: { deviceId?: string; takeover?: boolean } }>(
    '/api/channels/:id/token',
    { preHandler: requireUser, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const ch = getDb().prepare('SELECT id FROM channels WHERE id = ?').get(req.params.id);
      if (!ch) return reply.code(404).send({ error: 'canale_inesistente' });
      const me = req.user!;
      if (!permsOf(me.role).join) return reply.code(403).send({ error: 'non_permesso', message: 'Il tuo gruppo non può entrare nei canali.' });
      const deviceId = String(req.body?.deviceId ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'sconosciuto';
      const sessions = await userSessions(me.id).catch((e: unknown) => {
        req.log.warn({ err: e }, "controllo dispositivi fallito");
        return [];
      });
      const other = sessions.find((s) => s.deviceId !== deviceId);
      if (other && !req.body?.takeover) return reply.code(409).send({ error: 'gia_connesso', channelId: other.channelId });
      if (sessions.length) await kickUser(me.id);
      const res: TokenResponse = { token: await makeToken(me, req.params.id, deviceId), url: config.livekitPublicUrl };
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
    const send = (ev: ServerEvent) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
    send({ type: 'channels', channels: listChannels() });
    send({ type: 'presence', presence: presence.snapshot });
    const off = presence.subscribe((p) => send({ type: 'presence', presence: p }));
    const offBus = bus.on(send);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.raw.on('close', () => {
      clearInterval(ping);
      off();
      offBus();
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
