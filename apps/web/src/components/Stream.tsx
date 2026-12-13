// Condivisione schermo: pulsante per condividere, «Guarda» sulle schede, riquadro dello stream.
import { useEffect, useRef, useState } from 'react';
import { Cloud, ExternalLink, Eye, House, Maximize, Monitor, Zap, Minimize, MonitorUp, MonitorX, Volume2, X } from 'lucide-react';
import { bindOutput } from '../lib/output';
import { useApp, useSettings } from '../lib/store';
import { applyAllVolumes, canShareScreen, screenTrack, startSharing, stopSharing, stopWatching } from '../lib/voice';
import { api } from '../lib/api';
import { directStream, directStreamStats, streamShared, streamStutters } from '../lib/p2p';
import { useName } from '../lib/names';
import { applyViewerVolume, viewerTrack, viewerWatch } from '../lib/viewer';

/** pulsante nella barra della voce */
export function ShareButton() {
  const conn = useApp((s) => s.conn);
  const sharing = useApp((s) => s.sharing);
  const me = useApp((s) => s.me);
  const watchers = useApp((s) => s.participants.find((p) => p.isLocal)?.watchers.length ?? 0);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (conn !== 'connected' || !me || !me.perms.share || !canShareScreen()) return null;

  if (sharing) {
    return (
      <div className="share-live">
        <span className="live-dot" />
        <span className="small grow">
          In diretta · {watchers === 0 ? 'nessuno guarda (il PC non codifica)' : watchers === 1 ? '1 guarda' : `${watchers} guardano`}
        </span>
        <button className="icon danger" title="Smetti di condividere" onClick={() => void stopSharing()}>
          <MonitorX size={18} />
        </button>
      </div>
    );
  }

  return (
    <div className="share-wrap">
      <button className="share-btn" onClick={() => setOpen((o) => !o)}>
        <MonitorUp size={16} /> Condividi schermo
      </button>
      {open && (
        <div className="share-pop">
          <p className="small">
            <strong>1080p fino a 60 fps</strong>: se la linea non regge si abbassa la risoluzione, così resta fluido.
          </p>
          <p className="dim small">
            Parte solo quando qualcuno clicca «Guarda». Per l'audio del gioco scegli «Schermo intero» e spunta «Condividi audio
            di sistema».
          </p>
          <button
            className="primary"
            onClick={() => {
              setErr(null);
              startSharing()
                .then(() => setOpen(false))
                .catch((e: unknown) => {
                  const n = (e as { name?: string })?.name;
                  setErr(n === 'NotAllowedError' ? 'Condivisione annullata.' : 'Non sono riuscito a condividere lo schermo.');
                });
            }}
          >
            Scegli cosa condividere
          </button>
          {err && <p className="error small">{err}</p>}
        </div>
      )}
    </div>
  );
}

// ── schermo intero (anche Safari, che usa ancora i nomi con «webkit») ────────
type FsDoc = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void> | void };
type FsEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
const fsElement = (d: Document = document) => d.fullscreenElement ?? (d as FsDoc).webkitFullscreenElement ?? null;
function toggleFullscreen(el: HTMLElement | null, d: Document = document) {
  if (fsElement(d)) {
    const fd = d as FsDoc;
    void (d.exitFullscreen ? d.exitFullscreen() : fd.webkitExitFullscreen?.())?.catch?.(() => {});
    return;
  }
  if (!el) return;
  const fe = el as FsEl;
  // iPhone: a schermo intero può andare solo il video
  if (!el.requestFullscreen && !fe.webkitRequestFullscreen) {
    const v = el.querySelector('video') as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    return v?.webkitEnterFullscreen?.();
  }
  void (el.requestFullscreen ? el.requestFullscreen() : fe.webkitRequestFullscreen?.())?.catch?.(() => {});
}
function useIsFullscreen() {
  const [fs, setFs] = useState(false);
  useEffect(() => {
    const on = () => setFs(!!fsElement());
    document.addEventListener('fullscreenchange', on);
    document.addEventListener('webkitfullscreenchange', on);
    return () => {
      document.removeEventListener('fullscreenchange', on);
      document.removeEventListener('webkitfullscreenchange', on);
    };
  }, []);
  return fs;
}

// ── finestra separata per lo stream (da spostare su un altro schermo) ────────
/** apre (o riusa) la finestra dello stream e ci mette dentro un <video>; null se il browser blocca i popup */
function openStreamWindow(title: string): { win: Window; video: HTMLVideoElement } | null {
  const win = window.open('', 'brusio-stream', 'popup=yes,width=1280,height=760');
  if (!win) return null;
  const d = win.document;
  d.title = `${title} · Brusio`;
  d.body.replaceChildren();
  const style = d.createElement('style');
  style.textContent = `html,body{margin:0;height:100%;background:#000;overflow:hidden;cursor:default}
video{width:100%;height:100%;object-fit:contain;display:block;background:#000}
.hint{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);color:#cfd5e1;font:13px system-ui,sans-serif;
background:#0009;padding:6px 12px;border-radius:14px;transition:opacity .6s}`;
  d.head.replaceChildren(style);
  const video = d.createElement('video');
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true; // l'audio resta nella finestra principale (col suo volume)
  video.addEventListener('dblclick', () => toggleFullscreen(d.documentElement, d));
  video.addEventListener('pause', () => void video.play().catch(() => {}));
  const hint = d.createElement('div');
  hint.className = 'hint';
  hint.textContent = 'Doppio clic: schermo intero · spostala su un altro schermo trascinandola';
  setTimeout(() => (hint.style.opacity = '0'), 4000);
  d.body.append(video, hint);
  win.focus();
  return { win, video };
}

type StreamPath = 'direct' | 'lan' | 'server';
interface Move {
  to: StreamPath;
  /** al server perché guardano in più persone */
  shared: boolean;
  key: number;
}
const PATH_TEXT = {
  direct: { icon: Zap, title: 'Ora in diretto', why: 'Guardi solo tu: il video arriva senza passare dal server.' },
  lan: { icon: House, title: 'Ora in locale', why: 'Siete nella stessa casa: il video non passa da internet.' },
  server: { icon: Cloud, title: 'Ora dal server', why: 'Qui il video arriva più stabile.' },
} as const;

/** animazione del cambio di percorso: da chi trasmette a me, passando (o no) dal server */
function PathChange({ move }: { move: Move }) {
  const t = PATH_TEXT[move.to];
  return (
    <div className={`path-change to-${move.to}`} role="status">
      <div className="pc-route" aria-hidden>
        <Monitor size={22} />
        <span className="pc-line" />
        <span className="pc-mid">
          <t.icon size={22} />
        </span>
        <span className="pc-line late" />
        <Eye size={22} />
      </div>
      <strong>{t.title}</strong>
      <span className="small">{move.to === 'server' && move.shared ? 'Guardate in più persone: il video parte una volta sola e il server lo gira a tutti.' : t.why}</span>
    </div>
  );
}

/** riquadro grande con lo schermo di chi sto guardando */
export function StreamStage() {
  const watching = useApp((s) => s.watching);
  // si ridisegna quando cambiano i partecipanti (es. la traccia arriva)
  const p = useApp((s) => s.participants.find((x) => x.id === watching));
  // secondo dispositivo «solo stream»: stessa vista, ma la stanza è quella di lib/viewer.ts
  const viewer = useApp((s) => s.viewer);
  const viewed = viewer?.streams.find((x) => x.id === watching);
  useApp((s) => s.videoTick);
  const name = useName(watching ?? undefined, p?.name ?? viewed?.name ?? '');
  const volume = useSettings((s) => s.settings.streamVolume);
  const patch = useSettings((s) => s.patch);
  const boxRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const deafened = useApp((s) => s.deafened);
  const direct = watching ? directStream(watching) : null;
  const track = watching && !direct ? (viewer ? viewerTrack(watching) : screenTrack(watching)) : undefined;
  const isFs = useIsFullscreen();

  // passaggio tra diretto e server: l'ultima immagine resta ferma e sfuma nella nuova, con scritto cosa succede
  const holdRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [move, setMove] = useState<Move | null>(null);
  const [holding, setHolding] = useState(false);
  const last = useRef<{ id: string | null; path: StreamPath | null }>({ id: null, path: null });
  const path: StreamPath | null = direct ? (p?.link?.via === 'lan' ? 'lan' : 'direct') : track ? 'server' : null;
  const grab = () => {
    const el = videoRef.current;
    const cv = holdRef.current;
    if (!el?.videoWidth || !cv) return;
    cv.width = el.videoWidth;
    cv.height = el.videoHeight;
    cv.getContext('2d')?.drawImage(el, 0, 0);
    if (frameRef.current) frameRef.current.style.minHeight = `${el.clientHeight}px`; // senza video il riquadro si accorcerebbe
  };
  useEffect(() => {
    const was = last.current;
    if (was.id !== watching) {
      last.current = { id: watching, path };
      setMove(null);
      setHolding(false);
      if (frameRef.current) frameRef.current.style.minHeight = '';
      return;
    }
    if (!path || path === was.path) return;
    last.current = { id: watching, path };
    if (!was.path || !watching) return;
    const key = Date.now();
    setMove({ to: path, shared: streamShared(watching), key });
    setHolding(true);
    const el = videoRef.current as (HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }) | null;
    const shown = () => {
      setHolding(false);
      if (frameRef.current) frameRef.current.style.minHeight = '';
    };
    // il primo fotogramma del percorso nuovo; se il browser non lo dice, dopo 2 s si toglie comunque
    el?.requestVideoFrameCallback?.(shown);
    setTimeout(shown, 2_000);
    setTimeout(() => setMove((m) => (m?.key === key ? null : m)), 3_600);
  }, [path, watching]);

  // finestra separata: il video si vede lì, qui resta solo l'audio
  const [popup, setPopup] = useState<{ win: Window; video: HTMLVideoElement } | null>(null);
  useEffect(() => {
    if (!popup) return;
    const src = direct ?? (track?.mediaStreamTrack ? new MediaStream([track.mediaStreamTrack]) : null);
    popup.video.srcObject = src;
    if (src) void popup.video.play().catch(() => {});
  }, [popup, direct, track]);
  useEffect(() => {
    if (!popup) return;
    // chiusa dall'utente → il video torna qui
    const id = setInterval(() => popup.win.closed && setPopup(null), 500);
    return () => clearInterval(id);
  }, [popup]);
  // smetto di guardare (o cambio persona) → chiudo la finestra
  useEffect(() => () => popup?.win.close(), [popup, watching]);
  useEffect(() => {
    if (popup) popup.win.document.title = `${name} · Brusio`;
  }, [popup, name]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (direct) {
      // in diretto: video e audio del gioco nello stesso elemento
      el.srcObject = direct;
      const unbind = bindOutput(el);
      el.muted = false;
      // Safari può rifiutare l'audio senza un clic: allora parte almeno il video (muto)
      void el.play().catch(() => {
        el.muted = true;
        void el.play().catch(() => {});
      });
      return () => {
        grab();
        unbind();
        el.srcObject = null;
        el.muted = true;
      };
    }
    if (!track) return;
    track.attach(el);
    return () => {
      grab();
      track.detach(el);
    };
  }, [track, direct]);

  useEffect(() => {
    const el = videoRef.current;
    if (el && direct) el.volume = deafened ? 0 : Math.min(volume, 1);
  }, [direct, volume, deafened]);

  // qualità ricevuta: risoluzione, fotogrammi al secondo, banda
  const [stats, setStats] = useState('');
  useEffect(() => {
    let last: { bytes: number; t: number } | null = null;
    // scatti negli ultimi 10 s: in diretto fuori casa si passa al server; nel registro per capire da dove vengono
    // (con lo schermo fermo arrivano pochi fotogrammi: è uno scatto vero solo se si perdono anche pacchetti)
    const frozen: { ms: number; lost: number }[] = [];
    let prev: { ms: number; lost: number } | null = null;
    let loggedAt = 0;
    const id = setInterval(async () => {
      const report = direct ? await directStreamStats() : await track?.getRTCStatsReport();
      let line = '';
      report?.forEach((s) => {
        if (s.type !== 'inbound-rtp' || s.kind !== 'video') return;
        const now = s.timestamp as number;
        const kbps = last ? ((s.bytesReceived - last.bytes) * 8) / (now - last.t) : 0;
        last = { bytes: s.bytesReceived, t: now };
        const codec = (report.get(s.codecId) as { mimeType?: string } | undefined)?.mimeType?.replace('video/', '') ?? '';
        line = `${codec ? codec + ' · ' : ''}${s.frameWidth ?? '?'}×${s.frameHeight ?? '?'} · ${Math.round(s.framesPerSecond ?? 0)} fps · ${(kbps / 1000).toFixed(1)} Mbit/s`;
        const tot = { ms: (s.totalFreezesDuration ?? 0) * 1000, lost: (s.packetsLost ?? 0) + (s.nackCount ?? 0) };
        if (prev) frozen.push({ ms: Math.max(0, tot.ms - prev.ms), lost: Math.max(0, tot.lost - prev.lost) });
        prev = tot;
        if (frozen.length > 5) frozen.shift();
      });
      setStats(line);
      const ms = Math.round(frozen.reduce((a, b) => a + b.ms, 0));
      const lost = frozen.reduce((a, b) => a + b.lost, 0);
      if (watching && ms > 1500 && lost > 10 && frozen.length === 5) {
        const detail = `${ms} ms fermi su 10 s, ${lost} pacchetti persi, ${line}`;
        const moved = !!direct && streamStutters(watching, detail);
        if (!moved && Date.now() - loggedAt > 60_000) {
          loggedAt = Date.now();
          void api.diag(`stream da ${watching} ${direct ? 'in diretto' : 'via server'} scatta: ${detail}`);
        }
        frozen.length = 0;
      }
    }, 2000);
    return () => clearInterval(id);
  }, [direct, track, watching]);

  if (!watching || !(p || viewed)) return null;
  return (
    <section className="stage" ref={boxRef}>
      <div className="stage-bar">
        <span className="live-dot" />
        <strong>{name}</strong>
        <span className="dim small">
          {direct
            ? p?.link?.via === 'lan'
              ? '🏠 in locale'
              : p?.link?.via === 'vpn'
                ? '🔒 via VPN'
                : '⚡ in diretto'
            : track
              ? '☁️ via server'
              : 'collegamento allo stream…'}
          {stats && ` · ${stats}`}
        </span>
        <div className="spacer" />
        <Volume2 size={16} className="dim" />
        <input
          type="range"
          min={0}
          max={1.5}
          step={0.05}
          value={volume}
          aria-label="Volume dello stream"
          onChange={(e) => {
            patch({ streamVolume: Number(e.target.value) });
            applyAllVolumes();
            applyViewerVolume();
          }}
        />
        <button
          className="icon"
          title={popup ? 'Riporta lo stream qui' : 'Apri in una finestra separata (per spostarla su un altro schermo)'}
          onClick={() => {
            if (popup) return void popup.win.close();
            const w = openStreamWindow(name);
            if (w) setPopup(w);
            else alertPopup();
          }}
        >
          <ExternalLink size={16} />
        </button>
        <button
          className="icon"
          title={isFs ? 'Esci dallo schermo intero' : 'Schermo intero'}
          onClick={() => toggleFullscreen(boxRef.current)}
        >
          {isFs ? <Minimize size={16} /> : <Maximize size={16} />}
        </button>
        <button className="icon" title="Smetti di guardare" onClick={() => (viewer ? viewerWatch(null) : void stopWatching())}>
          <X size={16} />
        </button>
      </div>
      {popup && (
        <div className="stage-popped dim small">
          Lo stream è in una finestra separata.{' '}
          <button className="link" onClick={() => popup.win.close()}>
            Riportalo qui
          </button>
        </div>
      )}
      <div className="stage-frame" ref={frameRef}>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        // con la finestra separata il video qui si nasconde ma continua (porta l'audio del gioco in diretto)
        style={popup ? { display: 'none' } : undefined}
        // Safari ferma il video uscendo dallo schermo intero: è una diretta, si riparte subito
        onPause={(e) => void e.currentTarget.play().catch(() => {})}
        onDoubleClick={() => toggleFullscreen(boxRef.current)}
      />
      {!popup && <canvas ref={holdRef} className={`stage-hold ${holding ? 'on' : ''}`} aria-hidden />}
      {!popup && move && <PathChange key={move.key} move={move} />}
      </div>
    </section>
  );
}

function alertPopup() {
  useApp.getState().set({ notice: 'Il browser ha bloccato la finestra: consenti i popup per brusio.andreasmadl.com e riprova.' });
}
