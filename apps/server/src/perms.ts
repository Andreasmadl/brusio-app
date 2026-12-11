// Permessi per gruppo: valori di partenza (DEFAULT_PERMS) + modifiche dell'admin salvate nel DB.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { DEFAULT_PERMS, GROUPS, PERM_INFO, type PermKey, type Perms, type Role } from '@brusio/shared';
import { getDb } from './db/index.js';

let cache: Record<Role, Perms> | null = null;

function load(): Record<Role, Perms> {
  const out = Object.fromEntries(GROUPS.map((g) => [g, { ...DEFAULT_PERMS[g] }])) as Record<Role, Perms>;
  const rows = getDb().prepare('SELECT grp, perm, value FROM group_permissions').all() as { grp: Role; perm: PermKey; value: string }[];
  for (const r of rows) {
    if (r.grp === 'admin' || !out[r.grp] || !(r.perm in out[r.grp])) continue; // l'admin può sempre tutto
    try {
      (out[r.grp] as unknown as Record<string, unknown>)[r.perm] = JSON.parse(r.value);
    } catch {
      /* valore rovinato: resta quello di partenza */
    }
  }
  return out;
}

export function allPerms(): Record<Role, Perms> {
  return (cache ??= load());
}
export const permsOf = (g: Role): Perms => allPerms()[g] ?? DEFAULT_PERMS.indesiderati;

/** cambia un permesso di un gruppo (non dell'admin); restituisce un messaggio d'errore o null */
export function setPerm(g: Role, key: PermKey, value: unknown): string | null {
  if (g === 'admin') return "I permessi dell'admin non si cambiano.";
  if (!GROUPS.includes(g)) return 'Gruppo sconosciuto.';
  const info = PERM_INFO.find((p) => p.key === key);
  if (!info) return 'Permesso sconosciuto.';
  let v: boolean | number;
  if (info.kind === 'bool') {
    if (typeof value !== 'boolean') return 'Valore non valido.';
    v = value;
  } else {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n) || n < (info.min ?? 0) || n > (info.max ?? 1e6)) return 'Valore fuori dai limiti.';
    v = n;
  }
  getDb()
    .prepare('INSERT INTO group_permissions (grp, perm, value) VALUES (?,?,?) ON CONFLICT(grp, perm) DO UPDATE SET value = excluded.value')
    .run(g, key, JSON.stringify(v));
  cache = null;
  return null;
}

/** riporta un gruppo ai permessi di partenza */
export function resetPerms(g: Role) {
  getDb().prepare('DELETE FROM group_permissions WHERE grp = ?').run(g);
  cache = null;
}

/** preHandler: 403 se il mio gruppo non ha questo permesso (va dopo requireUser) */
export const requirePerm =
  (key: PermKey) =>
  async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!req.user) return void reply.code(401).send({ error: 'non_autenticato' });
    if (!permsOf(req.user.role)[key]) return void reply.code(403).send({ error: 'non_permesso', message: 'Il tuo gruppo non può farlo.' });
  };
