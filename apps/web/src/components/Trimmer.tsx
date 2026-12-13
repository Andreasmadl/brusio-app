// Taglio di un suono: forma d'onda con due maniglie, più una striscia con tutto il file quando è lungo.
import { useCallback, useEffect, useRef, useState, type PointerEvent as RPointer } from 'react';
import { Play, Square } from 'lucide-react';
import { LIMITS } from '@brusio/shared';
import { cut, peaks, playCut } from '../lib/trim';
import { soundVolume } from '../lib/sounds';

export interface Range {
  start: number;
  end: number;
}
const MAX = LIMITS.boardMaxMs / 1000;
const ENTRY = LIMITS.entryMaxMs / 1000;
const MIN = 0.2;
/** secondi visibili nella forma d'onda grande: abbastanza per vedere 10 s e spostare le maniglie con precisione */
const VIEW = 14;

const fmt = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

function draw(cv: HTMLCanvasElement | null, buf: AudioBuffer, from: number, to: number, sel: Range) {
  const g = cv?.getContext('2d');
  if (!cv || !g) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(cv.clientWidth * dpr));
  const h = Math.max(1, Math.round(cv.clientHeight * dpr));
  cv.width = w;
  cv.height = h;
  const bar = Math.max(2, Math.round(2 * dpr));
  const cols = Math.floor(w / (bar + dpr));
  const p = peaks(buf, from, to, cols);
  const top = Math.max(0.05, ...p);
  p.forEach((v, i) => {
    const t = from + ((i + 0.5) / cols) * (to - from);
    g.fillStyle = t >= sel.start && t <= sel.end ? '#8fb04f' : '#5c6156';
    const bh = Math.max(dpr, (v / top) * h * 0.92);
    g.fillRect(i * (bar + dpr), (h - bh) / 2, bar, bh);
  });
}

export function Trimmer({ buf, value, gain, onChange }: { buf: AudioBuffer; value: Range; gain: number; onChange: (r: Range) => void }) {
  const dur = buf.duration;
  const span = Math.min(dur, VIEW);
  const [view, setView] = useState(0); // inizio della parte visibile
  const [playing, setPlaying] = useState(false);
  const [head, setHead] = useState<number | null>(null);
  const big = useRef<HTMLCanvasElement>(null);
  const mini = useRef<HTMLCanvasElement>(null);
  const player = useRef<ReturnType<typeof playCut> | null>(null);
  const drag = useRef<{ what: 'start' | 'end' | 'move'; x: number; r: Range } | null>(null);

  const stop = useCallback(() => {
    player.current?.stop();
    player.current = null;
    setPlaying(false);
    setHead(null);
  }, []);
  useEffect(() => stop, [stop]);
  useEffect(() => player.current?.setGain(gain), [gain]);

  useEffect(() => {
    const paint = () => {
      draw(big.current, buf, view, view + span, value);
      if (dur > span) draw(mini.current, buf, 0, dur, value);
    };
    paint();
    window.addEventListener('resize', paint);
    return () => window.removeEventListener('resize', paint);
  }, [buf, view, span, dur, value]);

  // cursore che scorre durante il preascolto
  useEffect(() => {
    if (!playing) return;
    let id = 0;
    const tick = () => {
      if (player.current) setHead(Math.min(value.end, value.start + player.current.elapsed()));
      id = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(id);
  }, [playing, value]);

  const set = (r: Range) => {
    stop();
    onChange({ start: Math.round(r.start * 100) / 100, end: Math.round(r.end * 100) / 100 });
  };
  const setStart = (t: number, r = value) => {
    const start = Math.max(0, Math.min(t, r.end - MIN));
    set({ start, end: Math.min(r.end, start + MAX) });
  };
  const setEnd = (t: number, r = value) => {
    const end = Math.min(dur, Math.max(t, r.start + MIN));
    set({ start: Math.max(r.start, end - MAX), end });
  };
  const moveTo = (start: number, len = value.end - value.start) => {
    const s = Math.max(0, Math.min(start, dur - len));
    set({ start: s, end: s + len });
    return s;
  };

  const down = (what: 'start' | 'end' | 'move') => (e: RPointer<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { what, x: e.clientX, r: value };
  };
  const move = (e: RPointer<HTMLElement>) => {
    const d = drag.current;
    if (!d || !big.current) return;
    const dt = ((e.clientX - d.x) / big.current.clientWidth) * span;
    if (d.what === 'start') setStart(d.r.start + dt, d.r);
    else if (d.what === 'end') setEnd(d.r.end + dt, d.r);
    else moveTo(Math.max(view, Math.min(d.r.start + dt, view + span - (d.r.end - d.r.start))), d.r.end - d.r.start);
  };
  const up = () => (drag.current = null);

  /** striscia con tutto il file: un clic (o trascinando) porta lì la selezione e la vista */
  const jump = (e: RPointer<HTMLElement>) => {
    if (e.type === 'pointermove' && !e.buttons) return;
    if (e.type === 'pointerdown') e.currentTarget.setPointerCapture(e.pointerId);
    const box = e.currentTarget.getBoundingClientRect();
    const len = value.end - value.start;
    const s = moveTo(((e.clientX - box.left) / box.width) * dur - len / 2, len);
    setView(Math.max(0, Math.min(s - (span - len) / 2, dur - span)));
  };

  async function toggle() {
    if (playing) return stop();
    const piece = await cut(buf, value.start, value.end); // proprio quello che verrà caricato
    player.current?.stop();
    player.current = playCut(piece, soundVolume() || 0.6, gain, stop);
    setPlaying(true);
  }

  const pct = (t: number) => `${Math.max(0, Math.min(100, ((t - view) / span) * 100))}%`;
  const len = value.end - value.start;
  const visible = value.end > view && value.start < view + span;
  return (
    <div className="trim">
      {dur > span && (
        <div className="trim-mini" onPointerDown={jump} onPointerMove={jump} title="Tutto il file: clicca dove vuoi tagliare">
          <canvas ref={mini} />
          <div className="trim-window" style={{ left: `${(view / dur) * 100}%`, width: `${(span / dur) * 100}%` }} />
        </div>
      )}
      <div className="trim-big">
        <canvas ref={big} />
        {visible && (
          <div className="trim-sel" style={{ left: pct(value.start), right: `calc(100% - ${pct(value.end)})` }} onPointerDown={down('move')} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
            <span className="trim-h left" onPointerDown={down('start')} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
            <span className="trim-h right" onPointerDown={down('end')} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
          </div>
        )}
        {head !== null && <div className="trim-head" style={{ left: pct(head) }} />}
      </div>
      <div className="trim-row">
        <button type="button" onClick={() => void toggle()}>
          {playing ? <Square size={15} /> : <Play size={15} />} {playing ? 'Ferma' : 'Ascolta il taglio'}
        </button>
        <span className="small">
          <strong>{len.toFixed(1)} s</strong> <span className="dim">di {fmt(dur)}</span>
        </span>
      </div>
      <div className="trim-row">
        <Nudge label="Inizio" t={value.start} on={(d) => setStart(value.start + d)} />
        <Nudge label="Fine" t={value.end} on={(d) => setEnd(value.end + d)} />
      </div>
      <p className="dim small">
        {len > ENTRY ? `Per usarlo anche come suono d'ingresso tienilo entro ${ENTRY} secondi.` : 'Va bene anche come suono d’ingresso.'}
      </p>
    </div>
  );
}

/** regolazione fine: un decimo di secondo alla volta */
function Nudge({ label, t, on }: { label: string; t: number; on: (d: number) => void }) {
  return (
    <div className="nudge">
      <span className="dim small">{label}</span>
      <button type="button" onClick={() => on(-0.1)} aria-label={`${label}: un decimo prima`}>
        −
      </button>
      <span className="small">{fmt(t)}</span>
      <button type="button" onClick={() => on(0.1)} aria-label={`${label}: un decimo dopo`}>
        +
      </button>
    </div>
  );
}
