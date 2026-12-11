// Soprannomi personali: li vedo solo io, salvati sul mio account (validi su tutti i miei dispositivi).
import { api } from './api';
import { useApp } from './store';

export async function refreshNicknames() {
  useApp.getState().set({ nicknames: await api.nicknames() });
}

export async function setNickname(userId: string, nickname: string) {
  const r = await api.setNickname(userId, nickname);
  const next = { ...useApp.getState().nicknames };
  if (r.nickname) next[userId] = r.nickname;
  else delete next[userId];
  useApp.getState().set({ nicknames: next });
}

/** nome da mostrare per una persona: mio soprannome → suo nome attuale → nome di riserva */
export function useName(userId: string | undefined, fallback: string): string {
  return useApp((s) => (userId && (s.nicknames[userId] ?? s.users.find((u) => u.id === userId)?.displayName)) || fallback);
}

/** nome vero (per il suggerimento quando c'è un soprannome) */
export function useRealName(userId: string | undefined): string | undefined {
  return useApp((s) => (userId && s.nicknames[userId] ? s.users.find((u) => u.id === userId)?.displayName : undefined));
}
