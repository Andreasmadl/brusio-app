// Comandi di amministrazione da riga di comando (sulla VPS: `docker compose exec api node dist/cli.js …`)
import { getDb, now } from './db/index.js';
import { createLoginCode } from './auth.js';
import crypto from 'node:crypto';
import { config } from './config.js';
import { newId, sha256 } from './util.js';
import { allRoles, invalidatePerms, ownerId } from './perms.js';

const [cmd, ...args] = process.argv.slice(2);
const db = getDb();

function flag(name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function userByName(username: string) {
  const u = db.prepare('SELECT id, username FROM users WHERE username = ?').get(username) as
    | { id: string; username: string }
    | undefined;
  if (!u) throw new Error(`utente «${username}» inesistente`);
  return u;
}

switch (cmd) {
  case 'crea-utente': {
    const username = args[0];
    if (!username || !/^[a-zA-Z0-9_.-]{2,32}$/.test(username)) throw new Error('uso: crea-utente <username> [--nome "Nome"] [--admin]');
    const id = newId();
    const admin = args.includes('--admin');
    db.prepare('INSERT INTO users (id, username, display_name, role, grp, created_at) VALUES (?,?,?,?,?,?)').run(
      id,
      username,
      flag('nome') ?? username,
      admin ? 'admin' : 'member',
      admin ? 'admin' : 'amici',
      now(),
    );
    // ruoli: Admin con --admin, altrimenti Amici (se esistono)
    const roleRow = allRoles().find((r) => r.name === (admin ? 'Admin' : 'Amici'));
    if (roleRow) db.prepare('INSERT OR IGNORE INTO user_roles (user_id, role_id) VALUES (?,?)').run(id, roleRow.id);
    invalidatePerms();
    console.log(`utente creato: ${username}\ncodice di accesso (24 h, monouso): ${createLoginCode(id)}`);
    break;
  }
  case 'codice': {
    const u = userByName(args[0] ?? '');
    console.log(`codice di accesso per ${u.username} (24 h, monouso): ${createLoginCode(u.id)}`);
    break;
  }
  case 'canale': {
    const name = args.join(' ').trim();
    if (!name) throw new Error('uso: canale <nome>');
    const pos = (db.prepare('SELECT COALESCE(MAX(position),0)+1 AS p FROM channels').get() as { p: number }).p;
    db.prepare('INSERT INTO channels (id, name, position, created_at) VALUES (?,?,?,?)').run(newId(6), name, pos, now());
    console.log(`canale creato: ${name}`);
    break;
  }
  case 'invito': {
    const owner = ownerId();
    const admin = owner ? { id: owner } : undefined;
    if (!admin) throw new Error('serve almeno un admin');
    const hours = Number(flag('ore') ?? 72);
    const uses = Number(flag('usi') ?? 1);
    const kind = uses > 1 ? 'gruppo' : 'personale';
    const token = crypto.randomBytes(18).toString('base64url');
    const t = now();
    db.prepare('INSERT INTO invites (id, token_hash, created_by, expires_at, max_uses, note, created_at, kind) VALUES (?,?,?,?,?,?,?,?)').run(
      newId(),
      sha256(token),
      admin.id,
      t + hours * 3_600_000,
      uses,
      flag('nota') ?? null,
      t,
      kind,
    );
    console.log(`invito (${hours} h, ${uses} usi): ${config.publicOrigin}/invito/${token}`);
    break;
  }
  case 'elimina-utente': {
    // solo per account di prova o creati per errore: niente suoni in uso (quelli già eliminati non contano)
    const u = userByName(args[0] ?? '');
    const n = (db.prepare('SELECT COUNT(*) AS n FROM sounds WHERE owner_id = ? AND deleted_at IS NULL').get(u.id) as { n: number }).n;
    if (n) throw new Error(`${u.username} ha ${n} suoni: bloccalo dal pannello invece di eliminarlo`);
    db.transaction(() => {
      db.prepare('DELETE FROM invites WHERE created_by = ?').run(u.id); // i suoi link smettono di funzionare
      db.prepare('DELETE FROM sounds WHERE owner_id = ? AND deleted_at IS NOT NULL').run(u.id);
      db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
    })();
    console.log(`utente eliminato: ${u.username}`);
    break;
  }
  case 'elenco': {
    console.table(db.prepare('SELECT username, display_name, grp, disabled_at FROM users').all());
    console.table(db.prepare('SELECT id, name, position FROM channels ORDER BY position').all());
    break;
  }
  default:
    console.log('comandi: crea-utente <username> [--nome N] [--admin] · codice <username> · canale <nome> · invito [--ore 72] [--usi 1] [--nota X] · elimina-utente <username> · elenco');
}
