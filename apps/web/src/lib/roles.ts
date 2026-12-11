// Ruoli e permessi lato client: colori dei nomi, chi sta sopra chi (per mostrare i comandi giusti).
// Il server ricontrolla tutto: qui serve solo a non mostrare pulsanti che non funzionerebbero.
import type { ChannelPermKey, RoleInfo } from '@brusio/shared';
import { useApp } from './store';

export const rolesOf = (ids: string[], roles: RoleInfo[]) => roles.filter((r) => !r.isDefault && ids.includes(r.id));

/** ruolo più alto con un colore (per il colore del nome) */
export function nameColor(ids: string[] | undefined, roles: RoleInfo[]): string | undefined {
  if (!ids) return undefined;
  return roles.find((r) => !r.isDefault && r.color && ids.includes(r.id))?.color ?? undefined; // roles: dall'alto in basso
}

export function useNameColor(userId: string | undefined): string | undefined {
  return useApp((s) => nameColor(s.users.find((u) => u.id === userId)?.roles, s.roles));
}

/** posizione del ruolo più alto di una persona (proprietario = infinito) */
export function topOf(userId: string): number {
  const s = useApp.getState();
  const u = s.users.find((x) => x.id === userId);
  if (!u) return 0;
  if (u.isOwner) return 1e9;
  return Math.max(0, ...s.roles.filter((r) => u.roles.includes(r.id)).map((r) => r.position));
}

/** io sto sopra questa persona? */
export function iOutrank(userId: string): boolean {
  const me = useApp.getState().me;
  if (!me || me.id === userId) return false;
  return me.topPosition > topOf(userId);
}

/** canale in cui si trova adesso una persona (dalle presenze) */
export function channelOfUser(userId: string): string | null {
  const s = useApp.getState();
  if (s.channelId && s.participants.some((p) => p.id === userId)) return s.channelId;
  for (const [ch, list] of Object.entries(s.presence)) if (list.some((m) => m.userId === userId)) return ch;
  return null;
}

/** ho questo permesso nel canale indicato (o nel mio, o a livello di gruppo) */
export function canIn(channelId: string | null, key: ChannelPermKey): boolean {
  const s = useApp.getState();
  if (channelId) return !!s.channels.find((c) => c.id === channelId)?.perms[key];
  return !!s.me?.perms[key];
}

/** ruoli che posso assegnare: quelli sotto il mio (everyone escluso) */
export function assignableRoles(): RoleInfo[] {
  const s = useApp.getState();
  const top = s.me?.topPosition ?? 0;
  return s.roles.filter((r) => !r.isDefault && r.position < top);
}
