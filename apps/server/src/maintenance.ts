// Manutenzione automatica (all'avvio e ogni 6 ore):
// - copia del database del giorno in data/backups/ (tengo 14 giorni)
// - file dei suoni eliminati da più di 15 giorni → cancellati (così una copia del DB di 14 giorni
//   trova ancora tutti i suoi file)
// - sessioni scadute e codici vecchi → cancellati
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { getDb, now } from './db/index.js';

const DAY = 86_400_000;
const KEEP_BACKUPS = 14;
const SOUND_GRACE_DAYS = 15;
export const backupsDir = path.join(config.dataDir, 'backups');

async function backupDb() {
  fs.mkdirSync(backupsDir, { recursive: true });
  const day = new Date().toISOString().slice(0, 10);
  const dest = path.join(backupsDir, `brusio-${day}.db`);
  if (!fs.existsSync(dest)) {
    await getDb().backup(`${dest}.tmp`);
    fs.renameSync(`${dest}.tmp`, dest);
    console.log(`manutenzione: copia del database ${path.basename(dest)}`);
  }
  const all = fs.readdirSync(backupsDir).filter((f) => /^brusio-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
  for (const f of all.slice(0, Math.max(0, all.length - KEEP_BACKUPS))) fs.rmSync(path.join(backupsDir, f), { force: true });
}

function cleanSounds() {
  const db = getDb();
  const keep = new Set(
    (
      db.prepare('SELECT file_hash FROM sounds WHERE deleted_at IS NULL OR deleted_at > ?').all(now() - SOUND_GRACE_DAYS * DAY) as {
        file_hash: string;
      }[]
    ).map((r) => `${r.file_hash}.ogg`),
  );
  let n = 0;
  for (const f of fs.existsSync(config.soundsDir) ? fs.readdirSync(config.soundsDir) : []) {
    if (!/^[a-f0-9]{64}\.ogg$/.test(f) || keep.has(f)) continue;
    const p = path.join(config.soundsDir, f);
    if (Date.now() - fs.statSync(p).mtimeMs < DAY) continue; // appena caricato: non toccare
    fs.rmSync(p, { force: true });
    n++;
  }
  if (n) console.log(`manutenzione: ${n} file di suoni eliminati cancellati`);
}

/** foto profilo non più usate da nessuno (vecchie di almeno un giorno) */
function cleanAvatars() {
  const used = new Set(
    (
      getDb()
        .prepare(
          `SELECT avatar AS h FROM users WHERE avatar IS NOT NULL
           UNION SELECT icon FROM channels WHERE icon IS NOT NULL
           UNION SELECT value FROM app_settings WHERE key = 'group_icon' AND value IS NOT NULL`,
        )
        .all() as { h: string }[]
    ).map((r) => `${r.h}.webp`),
  );
  if (!fs.existsSync(config.avatarsDir)) return;
  for (const f of fs.readdirSync(config.avatarsDir)) {
    if (!/^[a-f0-9]{64}\.webp$/.test(f) || used.has(f)) continue;
    const p = path.join(config.avatarsDir, f);
    if (Date.now() - fs.statSync(p).mtimeMs > DAY) fs.rmSync(p, { force: true });
  }
}

function cleanAuth() {
  const db = getDb();
  const t = now();
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(t);
  db.prepare('DELETE FROM login_codes WHERE expires_at < ?').run(t - 7 * DAY);
}

export async function runMaintenance() {
  for (const [name, fn] of [
    ['copia database', backupDb],
    ['suoni', cleanSounds],
    ['foto profilo', cleanAvatars],
    ['sessioni', cleanAuth],
  ] as const) {
    try {
      await fn();
    } catch (e) {
      console.warn(`manutenzione (${name}) fallita:`, (e as Error).message);
    }
  }
}

export function startMaintenance() {
  setTimeout(() => void runMaintenance(), 60_000).unref();
  setInterval(() => void runMaintenance(), 6 * 3_600_000).unref();
}
