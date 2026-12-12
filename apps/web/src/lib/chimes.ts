// Suoni di notifica (entri, esci, qualcuno entra, muto…), sintetizzati al volo: niente file, tutti nostri.
// Ognuno si può spegnere in Impostazioni → Suoni, come su Discord.
import { audio, speakers } from './output';
import { useApp, useSettings } from './store';

export type ChimeKind = 'join' | 'leave' | 'userJoin' | 'userLeave' | 'mute' | 'unmute' | 'deafen' | 'undeafen' | 'streamStart' | 'streamStop' | 'moved';

export const CHIMES: { kind: ChimeKind; label: string }[] = [
  { kind: 'join', label: 'Entri in un canale' },
  { kind: 'leave', label: 'Esci da un canale' },
  { kind: 'userJoin', label: 'Qualcuno entra nel tuo canale' },
  { kind: 'userLeave', label: 'Qualcuno esce dal tuo canale' },
  { kind: 'mute', label: 'Microfono silenziato' },
  { kind: 'unmute', label: 'Microfono riattivato' },
  { kind: 'deafen', label: 'Audio disattivato' },
  { kind: 'undeafen', label: 'Audio riattivato' },
  { kind: 'streamStart', label: 'Qualcuno inizia una diretta' },
  { kind: 'streamStop', label: 'Una diretta finisce' },
  { kind: 'moved', label: 'Ti spostano di canale' },
];

/** note (Hz) e durata di ogni nota: due o tre toni morbidi */
const SHAPES: Record<ChimeKind, [number, number][]> = {
  join: [[523, 0.09], [784, 0.16]],
  leave: [[659, 0.09], [392, 0.16]],
  userJoin: [[587, 0.07], [880, 0.12]],
  userLeave: [[740, 0.07], [494, 0.12]],
  mute: [[440, 0.08], [330, 0.1]],
  unmute: [[330, 0.08], [440, 0.1]],
  deafen: [[392, 0.08], [294, 0.08], [220, 0.12]],
  undeafen: [[220, 0.08], [294, 0.08], [392, 0.12]],
  streamStart: [[523, 0.06], [659, 0.06], [988, 0.14]],
  streamStop: [[988, 0.06], [659, 0.06], [523, 0.14]],
  moved: [[698, 0.08], [698, 0.08], [880, 0.12]],
};

export const chimeEnabled = (k: ChimeKind) => useSettings.getState().settings.chimes[k] !== false;

export function chime(kind: ChimeKind, force = false) {
  const s = useSettings.getState().settings;
  if (!force && (!chimeEnabled(kind) || useApp.getState().deafened && kind !== 'undeafen')) return;
  const vol = Math.max(0, Math.min(1, s.chimeVolume ?? 0.5)) * 0.25;
  if (vol <= 0) return;
  const ctx = audio();
  let t = ctx.currentTime + 0.01;
  for (const [f, d] of SHAPES[kind]) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = f;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0008, t + d + 0.08);
    o.connect(g).connect(speakers());
    o.start(t);
    o.stop(t + d + 0.1);
    t += d * 0.85;
  }
}
