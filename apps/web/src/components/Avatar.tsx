// Avatar: foto profilo se c'è, altrimenti iniziali su un colore ricavato dal nome.
// Anello verde acqua quando la persona parla.
import { useState } from 'react';
import { useApp } from '../lib/store';

const PALETTE = ['#6b8e3a', '#3f7d6e', '#7a5fa8', '#b0577a', '#4a7bb0', '#a8743a', '#b04a4a', '#5f6f7d'];

export function hue(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
}

export const STATUS_LABEL = { online: 'Online', idle: 'Inattivo', dnd: 'Non disturbare', offline: 'Offline' } as const;

/** avatar con il pallino dello stato (online, inattivo, non disturbare, offline) */
export function AvatarStatus({ name, userId, size = 32, speaking = false, ring = 'var(--bg-side)' }: { name: string; userId: string; size?: number; speaking?: boolean; ring?: string }) {
  const st = useApp((s) => s.online[userId] ?? 'offline');
  const dot = Math.max(10, Math.round(size * 0.32));
  return (
    <span className="avatar-wrap" style={{ width: size, height: size }}>
      <Avatar name={name} userId={userId} size={size} speaking={speaking} />
      <span className={`status-dot st-${st}`} style={{ width: dot, height: dot, boxShadow: `0 0 0 ${Math.max(2, size / 14)}px ${ring}` }} title={STATUS_LABEL[st]} />
    </span>
  );
}

export function Avatar({
  name,
  userId,
  size = 32,
  speaking = false,
}: {
  name: string;
  userId?: string;
  size?: number;
  speaking?: boolean;
}) {
  const file = useApp((s) => (userId ? s.users.find((u) => u.id === userId)?.avatar : null));
  const [broken, setBroken] = useState<string | null>(null);
  const initials = name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  const showPhoto = !!file && broken !== file;
  return (
    <span
      className={`avatar ${speaking ? 'speaking' : ''} ${showPhoto ? 'photo' : ''}`}
      style={{ width: size, height: size, fontSize: size * 0.4, background: showPhoto ? undefined : hue(name) }}
      aria-hidden
    >
      {showPhoto ? <img src={`/avatars/${file}`} alt="" draggable={false} onError={() => setBroken(file)} /> : initials}
    </span>
  );
}
