// App Windows: file degli aggiornamenti e download dell'installer.
// - GET  /updates/latest.json     → letto dall'app (plugin updater di Tauri), pubblico
// - GET  /updates/<installer>      → pubblico (l'installer è firmato; la firma la controlla l'app)
// - GET  /download/windows         → rimanda all'ultimo installer
// - PUT  /api/desktop/files/<nome> e PUT /api/desktop/latest → SOLO GitHub Actions (token Bearer)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from '../config.js';

const FILE_RE = /^Brusio_(\d+\.\d+\.\d+)_x64-setup\.exe(\.sig)?$/;
const KEEP_VERSIONS = 3;

interface Latest {
  version: string;
  notes?: string;
  pub_date?: string;
  platforms: Record<string, { signature: string; url: string }>;
}

function authorized(req: FastifyRequest): boolean {
  const token = config.desktopUploadToken;
  if (!token) return false;
  const got = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  const a = Buffer.from(got);
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function versionOf(f: string) {
  return FILE_RE.exec(f)?.[1];
}
const cmpVer = (a: string, b: string) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
  return 0;
};

export async function desktopRoutes(app: FastifyInstance) {
  const dir = config.updatesDir;
  fs.mkdirSync(dir, { recursive: true });
  const latestPath = path.join(dir, 'latest.json');
  const readLatest = (): Latest | null => {
    try {
      return JSON.parse(fs.readFileSync(latestPath, 'utf8')) as Latest;
    } catch {
      return null;
    }
  };

  app.get('/updates/latest.json', async (_req, reply) => {
    const l = readLatest();
    if (!l) return reply.code(404).send({ error: 'nessuna_versione' });
    reply.header('Cache-Control', 'no-cache');
    return l;
  });

  app.get<{ Params: { file: string } }>('/updates/:file', async (req, reply) => {
    if (!FILE_RE.test(req.params.file)) return reply.code(404).send({ error: 'non_trovato' });
    const f = path.join(dir, req.params.file);
    if (!fs.existsSync(f)) return reply.code(404).send({ error: 'non_trovato' });
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    reply.header('Content-Disposition', `attachment; filename="${req.params.file}"`);
    reply.type(req.params.file.endsWith('.sig') ? 'text/plain' : 'application/vnd.microsoft.portable-executable');
    return fs.createReadStream(f);
  });

  app.get('/download/windows', async (_req, reply) => {
    const l = readLatest();
    const url = l?.platforms['windows-x86_64']?.url;
    if (!url) return reply.code(404).type('text/plain; charset=utf-8').send("L'app per Windows non è ancora pronta.");
    return reply.redirect(new URL(url).pathname, 302);
  });

  // ── pubblicazione (GitHub Actions) ───────────────────────────────────────
  app.register(async (scope) => {
    scope.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 200 * 1024 * 1024 }, (_r, body, done) =>
      done(null, body),
    );

    scope.put<{ Params: { file: string } }>(
      '/api/desktop/files/:file',
      { bodyLimit: 200 * 1024 * 1024, config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } },
      async (req, reply) => {
        if (!authorized(req)) return reply.code(401).send({ error: 'non_autorizzato' });
        if (!FILE_RE.test(req.params.file)) return reply.code(400).send({ error: 'nome_non_valido' });
        const body = req.body as Buffer;
        if (!Buffer.isBuffer(body) || body.length === 0) return reply.code(400).send({ error: 'vuoto' });
        const tmp = path.join(dir, `.${req.params.file}.tmp`);
        fs.writeFileSync(tmp, body);
        fs.renameSync(tmp, path.join(dir, req.params.file));
        return { ok: true, bytes: body.length };
      },
    );

    scope.put<{ Body: Latest }>('/api/desktop/latest', async (req, reply) => {
      if (!authorized(req)) return reply.code(401).send({ error: 'non_autorizzato' });
      const l = req.body;
      const win = l?.platforms?.['windows-x86_64'];
      if (!l?.version || !win?.signature || !win.url) return reply.code(400).send({ error: 'json_non_valido' });
      const file = path.basename(new URL(win.url).pathname);
      if (versionOf(file) !== l.version || !fs.existsSync(path.join(dir, file)))
        return reply.code(400).send({ error: 'installer_mancante', file });
      fs.writeFileSync(`${latestPath}.tmp`, JSON.stringify(l, null, 2));
      fs.renameSync(`${latestPath}.tmp`, latestPath);

      // tengo solo le ultime versioni
      const versions = [...new Set(fs.readdirSync(dir).map(versionOf).filter((v): v is string => !!v))].sort(cmpVer).reverse();
      for (const old of versions.slice(KEEP_VERSIONS)) {
        for (const f of fs.readdirSync(dir)) if (versionOf(f) === old) fs.rmSync(path.join(dir, f), { force: true });
      }
      req.log.info({ version: l.version }, 'nuova versione desktop pubblicata');
      return { ok: true, version: l.version };
    });
  });
}
