// Taglio dei suoni nel browser: si apre il file (anche una canzone intera), si sceglie un pezzo e al server
// arriva SOLO quel pezzo, in WAV mono 48 kHz (10 s = 960 KB, dentro il limite di 1 MB).
import { audio, soundGain, speakers } from './output';

export const SOURCE_MAX_BYTES = 30_000_000;
const SOURCE_MAX_S = 10 * 60;
const RATE = 48_000;

/** durata letta dall'intestazione: decodificare un file di un'ora riempirebbe la memoria */
function quickDuration(url: string): Promise<number> {
  return new Promise((ok) => {
    const el = new Audio();
    const done = (d: number) => {
      clearTimeout(t);
      el.removeAttribute('src');
      ok(d);
    };
    const t = setTimeout(() => done(NaN), 5000);
    el.preload = 'metadata';
    el.onloadedmetadata = () => done(el.duration);
    el.onerror = () => done(NaN);
    el.src = url;
  });
}

export async function openSound(file: File): Promise<AudioBuffer> {
  if (file.size > SOURCE_MAX_BYTES) throw new Error('File troppo grande: massimo 30 MB.');
  const url = URL.createObjectURL(file);
  const d = await quickDuration(url);
  URL.revokeObjectURL(url);
  if (Number.isFinite(d) && d > SOURCE_MAX_S) throw new Error('Audio troppo lungo: massimo 10 minuti.');
  return audio().decodeAudioData(await file.arrayBuffer());
}

/** picchi (0-1) di una parte del suono, uno per colonna del disegno */
export function peaks(buf: AudioBuffer, from: number, to: number, cols: number): Float32Array {
  const out = new Float32Array(cols);
  const a = Math.floor(from * buf.sampleRate);
  const n = Math.max(1, Math.floor((to - from) * buf.sampleRate));
  for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) {
    const data = buf.getChannelData(c);
    for (let x = 0; x < cols; x++) {
      const i0 = a + Math.floor((x * n) / cols);
      const i1 = Math.max(i0 + 1, a + Math.floor(((x + 1) * n) / cols));
      const step = Math.max(1, Math.floor((i1 - i0) / 200)); // basta un campione ogni tanto
      let m = out[x] ?? 0;
      for (let i = i0; i < i1; i += step) m = Math.max(m, Math.abs(data[i] ?? 0));
      out[x] = m;
    }
  }
  return out;
}

/** il pezzo scelto, mono, con una sfumatura brevissima ai bordi per non sentire il «click» del taglio */
export async function cut(buf: AudioBuffer, start: number, end: number): Promise<AudioBuffer> {
  const dur = end - start;
  const off = new OfflineAudioContext(1, Math.max(1, Math.round(dur * RATE)), RATE);
  const src = new AudioBufferSourceNode(off, { buffer: buf });
  const g = new GainNode(off, { gain: 0 });
  const fade = Math.min(0.008, dur / 4);
  g.gain.setValueAtTime(0, 0);
  g.gain.linearRampToValueAtTime(1, fade);
  g.gain.setValueAtTime(1, dur - fade);
  g.gain.linearRampToValueAtTime(0, dur);
  src.connect(g).connect(off.destination);
  src.start(0, start, dur);
  return off.startRendering();
}

export function toWav(buf: AudioBuffer): File {
  const data = buf.getChannelData(0);
  const v = new DataView(new ArrayBuffer(44 + data.length * 2));
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + data.length * 2, true);
  str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, buf.sampleRate, true);
  v.setUint32(28, buf.sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, data.length * 2, true);
  data.forEach((x, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 32767, true));
  return new File([v.buffer as ArrayBuffer], 'taglio.wav', { type: 'audio/wav' });
}

/** suona un pezzo già tagliato sull'uscita scelta; restituisce come fermarlo e l'inizio (tempo del contesto) */
export function playCut(buf: AudioBuffer, volume: number, gain: number, onEnd: () => void) {
  const c = audio();
  const src = new AudioBufferSourceNode(c, { buffer: buf });
  const g = new GainNode(c, { gain: volume });
  g.connect(speakers());
  const own = soundGain(c, g, gain);
  src.connect(own.input);
  src.onended = onEnd;
  src.start();
  const t0 = c.currentTime;
  return {
    stop: () => {
      src.onended = null;
      src.stop();
    },
    elapsed: () => c.currentTime - t0,
    /** volume del suono, anche mentre suona */
    setGain: own.set,
  };
}
