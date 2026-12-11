// Condivisione schermo: pulsante per condividere, «Guarda» sulle schede, riquadro dello stream.
import { useEffect, useRef, useState } from 'react';
import { Maximize, MonitorUp, MonitorX, Volume2, X } from 'lucide-react';
import { useApp, useSettings, type StreamQuality } from '../lib/store';
import { applyAllVolumes, canShareScreen, screenTrack, startSharing, STREAM_QUALITY, stopSharing, stopWatching } from '../lib/voice';
import { directStream, directStreamStats } from '../lib/p2p';
import { useName } from '../lib/names';

/** pulsante nella barra della voce */
export function ShareButton() {
  const conn = useApp((s) => s.conn);
  const sharing = useApp((s) => s.sharing);
  const me = useApp((s) => s.me);
  const watchers = useApp((s) => s.participants.find((p) => p.isLocal)?.watchers.length ?? 0);
  const quality = useSettings((s) => s.settings.streamQuality);
  const patch = useSettings((s) => s.patch);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (conn !== 'connected' || !me || !canShareScreen()) return null;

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
          <div className="small dim">Qualità</div>
          {(Object.keys(STREAM_QUALITY) as StreamQuality[]).map((k) => (
            <label key={k} className="radio">
              <input type="radio" checked={quality === k} onChange={() => patch({ streamQuality: k })} />
              {STREAM_QUALITY[k].label}
            </label>
          ))}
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

/** riquadro grande con lo schermo di chi sto guardando */
export function StreamStage() {
  const watching = useApp((s) => s.watching);
  // si ridisegna quando cambiano i partecipanti (es. la traccia arriva)
  const p = useApp((s) => s.participants.find((x) => x.id === watching));
  const name = useName(watching ?? undefined, p?.name ?? '');
  const volume = useSettings((s) => s.settings.streamVolume);
  const patch = useSettings((s) => s.patch);
  const boxRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const deafened = useApp((s) => s.deafened);
  const direct = watching ? directStream(watching) : null;
  const track = watching && !direct ? screenTrack(watching) : undefined;

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (direct) {
      // in diretto: video e audio del gioco nello stesso elemento
      el.srcObject = direct;
      el.muted = false;
      // Safari può rifiutare l'audio senza un clic: allora parte almeno il video (muto)
      void el.play().catch(() => {
        el.muted = true;
        void el.play().catch(() => {});
      });
      return () => {
        el.srcObject = null;
        el.muted = true;
      };
    }
    if (!track) return;
    track.attach(el);
    return () => {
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
    const id = setInterval(async () => {
      const report = direct ? await directStreamStats() : await track?.getRTCStatsReport();
      let line = '';
      report?.forEach((s) => {
        if (s.type !== 'inbound-rtp' || s.kind !== 'video') return;
        const now = s.timestamp as number;
        const kbps = last ? ((s.bytesReceived - last.bytes) * 8) / (now - last.t) : 0;
        last = { bytes: s.bytesReceived, t: now };
        line = `${s.frameWidth ?? '?'}×${s.frameHeight ?? '?'} · ${Math.round(s.framesPerSecond ?? 0)} fps · ${(kbps / 1000).toFixed(1)} Mbit/s`;
      });
      setStats(line);
    }, 2000);
    return () => clearInterval(id);
  }, [direct, track]);

  if (!watching || !p) return null;
  return (
    <section className="stage" ref={boxRef}>
      <div className="stage-bar">
        <span className="live-dot" />
        <strong>{name}</strong>
        <span className="dim small">
          {direct
            ? p.link?.via === 'lan'
              ? '🏠 in locale'
              : p.link?.via === 'vpn'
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
          }}
        />
        <button className="icon" title="Schermo intero" onClick={() => void boxRef.current?.requestFullscreen().catch(() => {})}>
          <Maximize size={16} />
        </button>
        <button className="icon" title="Smetti di guardare" onClick={() => void stopWatching()}>
          <X size={16} />
        </button>
      </div>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        // Safari ferma il video uscendo dallo schermo intero: è una diretta, si riparte subito
        onPause={(e) => void e.currentTarget.play().catch(() => {})}
        onDoubleClick={() => void boxRef.current?.requestFullscreen().catch(() => {})} />
    </section>
  );
}
