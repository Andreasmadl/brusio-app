// Permessi in stile Discord: ogni persona ha «everyone» + i suoi ruoli; i permessi si sommano.
// Nei canali valgono le eccezioni: prima quelle di everyone, poi quelle dei ruoli, poi quelle della persona.
// L'amministratore (permesso admin) e il proprietario ignorano le eccezioni.
import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  ALL_PERMS,
  CHANNEL_PERMS,
  mergePerms,
  NO_PERMS,
  PERM_INFO,
  type ChannelOverride,
  type ChannelPermKey,
  type ChannelPerms,
  type PermKey,
  type Perms,
  type RoleInfo,
} from '@brusio/shared';
import { getDb, now } from './db/index.js';

interface RoleRow {
  id: string;
  name: string;
  color: string | null;
  position: number;
  hoist: number;
  is_default: number;
  perms: string;
}

let rolesCache: RoleInfo[] | null = null;
let userRolesCache: Map<string, string[]> | null = null;
let overridesCache: Map<string, ChannelOverride[]> | null = null;
let ownerCache: string | null | undefined;

export function invalidatePerms() {
  rolesCache = null;
  userRolesCache = null;
  overridesCache = null;
  ownerCache = undefined;
}

/** se il database è stato cambiato da un altro programma (la riga di comando), le copie in memoria non valgono più */
let seenVersion = -1;
function fresh() {
  const v = getDb().pragma('data_version', { simple: true }) as number;
  if (v !== seenVersion) {
    seenVersion = v;
    invalidatePerms();
  }
}

const parsePerms = (s: string): Perms => {
  try {
    return { ...NO_PERMS, ...(JSON.parse(s) as Partial<Perms>) };
  } catch {
    return { ...NO_PERMS };
  }
};

/** tutti i ruoli, dal più alto al più basso (everyone in fondo) */
export function allRoles(): RoleInfo[] {
  fresh();
  if (rolesCache) return rolesCache;
  const db = getDb();
  seedRoles();
  const counts = new Map(
    (db.prepare('SELECT ur.role_id, COUNT(*) AS n FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE u.disabled_at IS NULL GROUP BY ur.role_id').all() as {
      role_id: string;
      n: number;
    }[]).map((r) => [r.role_id, r.n]),
  );
  const total = (db.prepare('SELECT COUNT(*) AS n FROM users WHERE disabled_at IS NULL').get() as { n: number }).n;
  rolesCache = (db.prepare('SELECT * FROM roles ORDER BY position DESC').all() as RoleRow[]).map((r) => ({
    id: r.id,
    name: r.name,
    color: r.color,
    position: r.position,
    hoist: !!r.hoist,
    isDefault: !!r.is_default,
    perms: parsePerms(r.perms),
    memberCount: r.is_default ? total : (counts.get(r.id) ?? 0),
  }));
  return rolesCache;
}
export const everyoneRole = () => allRoles().find((r) => r.isDefault)!;
export const roleById = (id: string) => allRoles().find((r) => r.id === id);

export function userRoleIds(userId: string): string[] {
  fresh();
  if (!userRolesCache) {
    userRolesCache = new Map();
    for (const r of getDb().prepare('SELECT user_id, role_id FROM user_roles').all() as { user_id: string; role_id: string }[]) {
      const l = userRolesCache.get(r.user_id) ?? [];
      l.push(r.role_id);
      userRolesCache.set(r.user_id, l);
    }
  }
  return userRolesCache.get(userId) ?? [];
}

/** proprietario del gruppo (il primo admin): può sempre tutto, nessuno lo tocca */
export function ownerId(): string | null {
  fresh();
  if (ownerCache !== undefined) return ownerCache;
  ownerCache =
    (getDb().prepare("SELECT value FROM app_settings WHERE key = 'owner'").get() as { value: string } | undefined)?.value ?? null;
  return ownerCache;
}

export function basePerms(userId: string): Perms {
  if (userId === ownerId()) return mergePerms([ALL_PERMS]);
  const ids = userRoleIds(userId);
  const list = allRoles().filter((r) => r.isDefault || ids.includes(r.id));
  const merged = mergePerms(list.map((r) => r.perms));
  // «Amministratore» vale tutto: ogni permesso acceso, nessuna attesa, almeno i suoni del suo ruolo
  if (merged.admin) return { ...ALL_PERMS, cooldownSec: 0, maxSounds: Math.max(merged.maxSounds, 100) };
  return merged;
}

/** posizione del ruolo più alto (proprietario = infinito) */
export function topPos(userId: string): number {
  if (userId === ownerId()) return 1e9;
  const ids = userRoleIds(userId);
  return Math.max(0, ...allRoles().filter((r) => ids.includes(r.id)).map((r) => r.position));
}

/** chi agisce sta sopra il bersaglio (per moderare, assegnare ruoli, ecc.) */
export const outranks = (actorId: string, targetId: string) => actorId !== targetId && topPos(actorId) > topPos(targetId);

export function channelOverrides(channelId: string): ChannelOverride[] {
  fresh();
  if (!overridesCache) {
    overridesCache = new Map();
    for (const r of getDb().prepare('SELECT * FROM channel_overrides').all() as {
      channel_id: string;
      kind: 'role' | 'user';
      target_id: string;
      allow: string;
      deny: string;
    }[]) {
      const l = overridesCache.get(r.channel_id) ?? [];
      l.push({ kind: r.kind, id: r.target_id, allow: JSON.parse(r.allow) as ChannelPermKey[], deny: JSON.parse(r.deny) as ChannelPermKey[] });
      overridesCache.set(r.channel_id, l);
    }
  }
  return overridesCache.get(channelId) ?? [];
}

/** i permessi di una persona in un canale */
export function channelPerms(userId: string, channelId: string): ChannelPerms {
  const base = basePerms(userId);
  const out = Object.fromEntries(CHANNEL_PERMS.map((k) => [k, !!base[k]])) as ChannelPerms;
  if (base.admin) return Object.fromEntries(CHANNEL_PERMS.map((k) => [k, true])) as ChannelPerms;
  const ov = channelOverrides(channelId);
  const apply = (allow: ChannelPermKey[], deny: ChannelPermKey[]) => {
    for (const k of deny) out[k] = false;
    for (const k of allow) out[k] = true;
  };
  const everyone = everyoneRole();
  const ev = ov.find((o) => o.kind === 'role' && o.id === everyone.id);
  if (ev) apply(ev.allow, ev.deny);
  const mine = userRoleIds(userId);
  const allow = new Set<ChannelPermKey>();
  const deny = new Set<ChannelPermKey>();
  for (const o of ov) {
    if (o.kind !== 'role' || !mine.includes(o.id)) continue;
    o.allow.forEach((k) => allow.add(k));
    o.deny.forEach((k) => deny.add(k));
  }
  apply([...allow], [...deny]);
  const u = ov.find((o) => o.kind === 'user' && o.id === userId);
  if (u) apply(u.allow, u.deny);
  if (!out.view) for (const k of CHANNEL_PERMS) out[k] = false; // non lo vede: non può fare niente lì dentro
  if (!out.join) out.speak = out.share = false;
  return out;
}

/** il canale è privato: everyone non lo vede */
export function isPrivate(channelId: string): boolean {
  const ev = channelOverrides(channelId).find((o) => o.kind === 'role' && o.id === everyoneRole().id);
  return !!ev?.deny.includes('view');
}

/** controlla un valore di permesso; restituisce il valore pulito o un errore */
export function cleanPerms(input: unknown): Perms | string {
  if (!input || typeof input !== 'object') return 'Permessi non validi.';
  const out = { ...NO_PERMS };
  for (const info of PERM_INFO) {
    const v = (input as Record<string, unknown>)[info.key];
    if (v === undefined) continue;
    if (info.kind === 'bool') {
      if (typeof v !== 'boolean') return `Valore non valido per «${info.label}».`;
      (out as unknown as Record<string, boolean>)[info.key] = v;
    } else {
      const n = Math.round(Number(v));
      if (!Number.isFinite(n) || n < (info.min ?? 0) || n > (info.max ?? 1e6)) return `«${info.label}» fuori dai limiti.`;
      (out as unknown as Record<string, number>)[info.key] = n;
    }
  }
  return out;
}

/** preHandler: 403 se non ho questo permesso a livello di gruppo (va dopo requireUser) */
export const requirePerm =
  (key: PermKey) =>
  async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!req.user) return void reply.code(401).send({ error: 'non_autenticato' });
    if (!basePerms(req.user.id)[key]) return void reply.code(403).send({ error: 'non_permesso', message: 'Non hai il permesso per farlo.' });
  };

// ── primo avvio: i vecchi gruppi diventano ruoli ─────────────────────────────
// Permessi di partenza; quelli del vecchio pannello (group_permissions) li sovrascrivono dove c'erano.
const P = (p: Partial<Perms>): Perms => ({ ...NO_PERMS, ...p });
const SEED: { grp: string; name: string; color: string | null; position: number; hoist: boolean; perms: Perms }[] = [
  { grp: 'admin', name: 'Admin', color: '#e0a83a', position: 4, hoist: true, perms: P({ admin: true, maxSounds: 100 }) },
  {
    grp: 'moderatore', name: 'Moderatori', color: '#5aa7e0', position: 3, hoist: true,
    perms: P({ view: true, join: true, speak: true, share: true, watch: true, play: true, upload: true, maxSounds: 60, entrySound: true, muteOthers: true,
      deleteAny: true, invites: true, users: true, muteMembers: true, deafenMembers: true, moveMembers: true, priority: true, setStatus: true }),
  },
  {
    grp: 'amici', name: 'Amici', color: '#7fa34a', position: 2, hoist: true,
    perms: P({ view: true, join: true, speak: true, share: true, watch: true, play: true, entrySound: true, setStatus: true }),
  },
  { grp: 'ospiti', name: 'Ospiti', color: '#9aa0aa', position: 1, hoist: true, perms: P({ view: true, join: true, speak: true, watch: true, play: true, cooldownSec: 5 }) },
];

function seedRoles() {
  const db = getDb();
  if ((db.prepare('SELECT COUNT(*) AS n FROM roles').get() as { n: number }).n > 0) return;
  db.transaction(() => {
    const t = now();
    // everyone = quello che potevano fare gli «indesiderati»: entrare e ascoltare
    db.prepare('INSERT INTO roles (id, name, color, position, hoist, is_default, perms, created_at) VALUES (?,?,?,?,?,?,?,?)').run(
      randomUUID(), 'everyone', null, 0, 0, 1, JSON.stringify(P({ view: true, join: true })), t,
    );
    const old = new Map<string, Record<string, unknown>>();
    try {
      for (const r of db.prepare('SELECT grp, perm, value FROM group_permissions').all() as { grp: string; perm: string; value: string }[]) {
        const m = old.get(r.grp) ?? {};
        m[r.perm] = JSON.parse(r.value);
        old.set(r.grp, m);
      }
    } catch {
      /* tabella assente: nessuna modifica vecchia */
    }
    for (const s of SEED) {
      const id = randomUUID();
      const o = old.get(s.grp) ?? {};
      const perms = { ...s.perms };
      for (const k of ['join', 'speak', 'share', 'watch', 'play', 'cooldownSec', 'maxSounds', 'entrySound', 'muteOthers', 'invites'] as const)
        if (k in o && s.grp !== 'admin') (perms as unknown as Record<string, unknown>)[k] = o[k];
      db.prepare('INSERT INTO roles (id, name, color, position, hoist, is_default, perms, created_at) VALUES (?,?,?,?,?,?,?,?)').run(
        id, s.name, s.color, s.position, s.hoist ? 1 : 0, 0, JSON.stringify(perms), t,
      );
      db.prepare('INSERT INTO user_roles (user_id, role_id) SELECT id, ? FROM users WHERE grp = ?').run(id, s.grp);
      db.prepare('UPDATE invites SET role_id = ? WHERE grp = ?').run(id, s.grp);
    }
    const owner = db.prepare("SELECT id FROM users WHERE grp = 'admin' AND disabled_at IS NULL ORDER BY created_at LIMIT 1").get() as { id: string } | undefined;
    if (owner) db.prepare("INSERT INTO app_settings (key, value) VALUES ('owner', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(owner.id);
  })();
  console.log('ruoli creati dai vecchi gruppi');
}
