// Chi è collegato a Brusio (ha la pagina aperta: flusso SSE) e con che stato, come i pallini di Discord.
// Stato scelto (online / inattivo / non disturbare / invisibile) dal DB; «inattivo» anche in automatico
// quando il client segnala che la persona non tocca niente da un po'. Invisibile = offline per gli altri.
import type { ShownStatus, UserStatus } from '@brusio/shared';
import { getDb } from './db/index.js';
import { bus } from './bus.js';

const connections = new Map<string, number>();
const autoIdle = new Set<string>();
let last = '';

export function onlineMap(): Record<string, Exclude<ShownStatus, 'offline'>> {
  const ids = [...connections.keys()];
  if (!ids.length) return {};
  const rows = getDb()
    .prepare(`SELECT id, status FROM users WHERE id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids) as { id: string; status: UserStatus }[];
  const out: Record<string, Exclude<ShownStatus, 'offline'>> = {};
  for (const r of rows) {
    if (r.status === 'invisible') continue;
    out[r.id] = r.status === 'dnd' ? 'dnd' : r.status === 'idle' || autoIdle.has(r.id) ? 'idle' : 'online';
  }
  return out;
}

/** manda il nuovo elenco solo se è cambiato */
export function announceOnline() {
  const online = onlineMap();
  const key = JSON.stringify(online);
  if (key === last) return;
  last = key;
  bus.emit({ type: 'online', online });
}

export function connected(userId: string) {
  connections.set(userId, (connections.get(userId) ?? 0) + 1);
  announceOnline();
  return () => {
    const n = (connections.get(userId) ?? 1) - 1;
    if (n <= 0) {
      connections.delete(userId);
      autoIdle.delete(userId);
    } else connections.set(userId, n);
    // piccolo ritardo: ricaricare la pagina non deve far lampeggiare «offline»
    setTimeout(announceOnline, 4000);
  };
}

export function setAutoIdle(userId: string, idle: boolean) {
  if (idle) autoIdle.add(userId);
  else autoIdle.delete(userId);
  announceOnline();
}
