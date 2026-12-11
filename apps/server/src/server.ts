import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { config } from './config.js';
import { getDb } from './db/index.js';
import { apiRoutes } from './routes/api.js';
import { soundRoutes } from './routes/sounds.js';
import { desktopRoutes } from './routes/desktop.js';
import { accountRoutes } from './routes/accounts.js';
import { adminRoutes } from './routes/admin.js';
import { startMaintenance } from './maintenance.js';
import { startPresencePolling } from './livekit/index.js';

const app = Fastify({
  logger: { level: process.env.LOG_LEVEL ?? 'info' },
  trustProxy: config.trustProxy,
  bodyLimit: 2 * 1024 * 1024,
});

getDb();

await app.register(cookie);
await app.register(rateLimit, { global: true, max: 300, timeWindow: '1 minute' });

const wsOrigin = config.publicOrigin.replace(/^http/, 'ws');
const csp = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  // ipc: e http://ipc.localhost servono all'app Windows (Tauri) per parlare col suo guscio
  `connect-src 'self' ${wsOrigin} ipc: http://ipc.localhost`,
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

app.addHook('onSend', async (req, reply) => {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
  if (!req.url.startsWith('/api/')) reply.header('Content-Security-Policy', csp);
});

await app.register(apiRoutes);
await app.register(soundRoutes);
await app.register(desktopRoutes);
await app.register(accountRoutes);
await app.register(adminRoutes);

// webapp compilata (in produzione)
if (config.webDir && fs.existsSync(config.webDir)) {
  const indexHtml = fs.readFileSync(path.join(config.webDir, 'index.html'));
  await app.register(fastifyStatic, {
    root: config.webDir,
    wildcard: false,
    index: false,
    setHeaders: (res, file) => {
      if (file.includes(`${path.sep}assets${path.sep}`)) res.header('Cache-Control', 'public, max-age=31536000, immutable');
      else res.header('Cache-Control', 'no-cache');
    },
  });
  app.get('/*', async (req, reply) => {
    const rel = decodeURIComponent((req.params as { '*': string })['*'] ?? '');
    const file = path.join(config.webDir!, rel);
    if (rel && file.startsWith(config.webDir!) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return reply.sendFile(rel);
    }
    return reply.type('text/html').header('Cache-Control', 'no-cache').send(indexHtml);
  });
}

app.setNotFoundHandler((req, reply) => reply.code(404).send({ error: 'non_trovato', path: req.url }));

startPresencePolling();
startMaintenance();

await app.listen({ port: config.port, host: config.host });
