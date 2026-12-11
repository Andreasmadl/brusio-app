import { useEffect, useState } from 'react';
import { setNickname } from '../lib/names';
import { useApp } from '../lib/store';

/** campo «soprannome» per una persona: lo vedo solo io */
export function NicknameField({ userId, realName, compact = false }: { userId: string; realName: string; compact?: boolean }) {
  const current = useApp((s) => s.nicknames[userId] ?? '');
  const [value, setValue] = useState(current);
  const [state, setState] = useState<'idle' | 'saved' | 'error'>('idle');
  useEffect(() => setValue(current), [current]);

  async function save() {
    if (value.trim() === current) return;
    try {
      await setNickname(userId, value);
      setState('saved');
      setTimeout(() => setState('idle'), 1500);
    } catch {
      setState('error');
    }
  }

  return (
    <label className={`nickname-field ${compact ? 'compact' : ''}`} onClick={(e) => e.stopPropagation()}>
      {!compact && <span className="small dim">Soprannome (lo vedi solo tu)</span>}
      <input
        value={value}
        maxLength={32}
        placeholder={realName}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
        aria-label={`Soprannome per ${realName}`}
      />
      {state === 'saved' && <span className="small ok">salvato</span>}
      {state === 'error' && <span className="small error">da 2 a 32 caratteri</span>}
    </label>
  );
}
