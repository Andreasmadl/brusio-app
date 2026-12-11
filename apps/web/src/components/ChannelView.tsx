import { useEffect, useState } from 'react';
import { HeadphoneOff, MicOff, Signal, SignalLow, SignalZero, Volume2 } from 'lucide-react';
import { useApp, useSettings, type VoiceParticipant } from '../lib/store';
import { applyAllVolumes, join, stopWatching, watch } from '../lib/voice';
import { StreamStage } from './Stream';
import { Avatar } from './Avatar';
import { Name } from './Name';
import { NicknameField } from './NicknameField';
import { useName } from '../lib/names';
import { Soundboard } from './Soundboard';

export function ChannelView() {
  const channelId = useApp((s) => s.channelId);
  const channels = useApp((s) => s.channels);
  const participants = useApp((s) => s.participants);
  const conn = useApp((s) => s.conn);
  const notice = useApp((s) => s.notice);
  const channel = channels.find((c) => c.id === channelId);

  if (!channel) {
    return (
      <main className="main empty">
        <img src="/logo.svg" alt="" width={72} height={72} />
        <h2>Benvenuto su Brusio</h2>
        {notice && <p className="notice">{notice}</p>}
        <p className="dim">Scegli un canale a sinistra per entrare.</p>
        {channels[0] && (
          <button className="primary" onClick={() => void join(channels[0]!.id)}>
            Entra in «{channels[0].name}»
          </button>
        )}
      </main>
    );
  }

  return (
    <main className="main">
      <header className="main-header">
        <Volume2 size={20} />
        <h2>{channel.name}</h2>
        <span className="dim small">{conn === 'connected' ? `${participants.length} presenti` : 'connessione…'}</span>
        <div className="spacer" />
        <SoundToast />
      </header>
      <StreamStage />
      <section className="grid">
        {participants.map((p) => (
          <Card key={p.id} p={p} />
        ))}
      </section>
      <Soundboard />
    </main>
  );
}

function SoundToast() {
  const last = useApp((s) => s.lastSound);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!last) return;
    const t = setTimeout(() => tick((x) => x + 1), 3200);
    return () => clearTimeout(t);
  }, [last]);
  if (!last || Date.now() - last.at > 3000) return null;
  return (
    <span className="toast small" key={last.at}>
      🔊 <strong><Name userId={last.byId} fallback={last.by} /></strong> · {last.name}
    </span>
  );
}

function QualityIcon({ q }: { q: string }) {
  if (q === 'excellent' || q === 'good') return <Signal size={14} className={q === 'excellent' ? 'ok' : 'warn'} />;
  if (q === 'poor') return <SignalLow size={14} className="bad" />;
  if (q === 'lost') return <SignalZero size={14} className="bad" />;
  return null;
}

function Card({ p }: { p: VoiceParticipant }) {
  const vol = useSettings((s) => s.settings.userVolumes[p.id] ?? 1);
  const setUserVolume = useSettings((s) => s.setUserVolume);
  const [open, setOpen] = useState(false);
  const shown = useName(p.id, p.name);
  const watching = useApp((s) => s.watching);

  return (
    <div className={`card ${p.speaking ? 'speaking' : ''}`} onClick={() => !p.isLocal && setOpen((o) => !o)}>
      <Avatar name={shown} userId={p.id} size={72} speaking={p.speaking} />
      <div className="card-name">
        <Name userId={p.id} fallback={p.name} />
        {p.isLocal && <span className="dim small"> (tu)</span>}
      </div>
      {p.streaming && !p.isLocal && (
        <button
          className={`watch-btn ${watching === p.id ? 'on' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            void (watching === p.id ? stopWatching() : watch(p.id));
          }}
        >
          {watching === p.id ? 'Smetti di guardare' : '📺 Guarda'}
        </button>
      )}
      {p.streaming && p.isLocal && <span className="live-pill">IN DIRETTA</span>}
      <div className="card-icons">
        {p.deafened ? <HeadphoneOff size={16} className="bad" /> : p.muted ? <MicOff size={16} className="bad" /> : null}
        <QualityIcon q={p.quality} />
        {p.ping !== null && (
          <span
            className={`ping small ${p.ping > 120 ? 'bad' : p.ping > 60 ? 'warn' : 'dim'}`}
            title="Ping verso il server (andata e ritorno). Ritardo tra due persone ≈ metà del ping di ognuno + ~40 ms di buffer."
          >
            {p.ping} ms
          </span>
        )}
        {!p.isLocal && vol !== 1 && <span className="dim small">{Math.round(vol * 100)}%</span>}
      </div>
      {open && !p.isLocal && (
        <div className="card-volume" onClick={(e) => e.stopPropagation()}>
          <label className="small dim">Volume di {shown}</label>
          <input
            type="range"
            min={0}
            max={2}
            step={0.05}
            value={vol}
            onChange={(e) => {
              setUserVolume(p.id, Number(e.target.value));
              applyAllVolumes();
            }}
          />
          <div className="row small">
            <span>{Math.round(vol * 100)}%</span>
            <button className="link" onClick={() => (setUserVolume(p.id, 1), applyAllVolumes())}>
              ripristina
            </button>
          </div>
          <NicknameField userId={p.id} realName={p.name} />
        </div>
      )}
    </div>
  );
}
