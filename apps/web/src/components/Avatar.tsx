// Avatar: foto profilo se c'è, altrimenti iniziali su un colore ricavato dal nome.
// Anello verde acqua quando la persona parla.
import { useState } from 'react';
import { useApp } from '../lib/store';

const PALETTE = ['#f5a524', '#2dd4bf', '#a78bfa', '#f472b6', '#60a5fa', '#34d399', '#fb7185', '#facc15'];

function hue(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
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
