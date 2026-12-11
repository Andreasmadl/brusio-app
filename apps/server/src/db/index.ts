import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from '../config.js';

export type DB = Database.Database;

let db: DB | undefined;

export function getDb(): DB {
  if (db) return db;
  fs.mkdirSync(config.dataDir, { recursive: true });
  db = new Database(config.dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

/** Applica in ordine i file NNN_*.sql non ancora applicati (user_version = ultimo numero). */
function migrate(d: DB) {
  const current = d.pragma('user_version', { simple: true }) as number;
  const files = fs
    .readdirSync(config.migrationsDir)
    .filter((f) => /^\d{3}_.+\.sql$/.test(f))
    .sort();
  for (const f of files) {
    const n = Number(f.slice(0, 3));
    if (n <= current) continue;
    const sql = fs.readFileSync(path.join(config.migrationsDir, f), 'utf8');
    d.transaction(() => {
      d.exec(sql);
      d.pragma(`user_version = ${n}`);
    })();
    console.log(`migrazione applicata: ${f}`);
  }
}

export const now = () => Date.now();
