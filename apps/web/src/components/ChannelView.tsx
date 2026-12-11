import { useEffect, useState } from 'react';
import { HeadphoneOff, MicOff, ShieldBan, Signal, SignalLow, SignalZero, Volume2 } from 'lucide-react';
import { canModerate, GROUP_LABEL } from '@brusio/shared';
import { api, ApiError } from '../lib/api';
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
        <WelcomeLogo />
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
        {channel.icon ? <img className="ch-icon big" src={`/avatars/${channel.icon}`} alt="" width={28} height={28} /> : <Volume2 size={20} />}
        <h2>{channel.name}</h2>
        <span className="dim small">{conn === 'connected' ? `${participants.length} presenti` : 'connessione…'}</span>
        <div className="spacer" />
        <SoundToast />
      </header>
      {notice && <ChannelNotice text={notice} />}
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
  const canWatch = useApp((s) => !!s.me?.perms.watch);
  const role = useApp((s) => s.users.find((u) => u.id === p.id)?.role);

  return (
    <div className={`card ${p.speaking ? 'speaking' : ''}`} onClick={() => !p.isLocal && setOpen((o) => !o)}>
      <Avatar name={shown} userId={p.id} size={72} speaking={p.speaking} />
      <div className="card-name">
        <Name userId={p.id} fallback={p.name} />
        {p.isLocal && <span className="dim small"> (tu)</span>}
      </div>
      {role && role !== 'amici' && <span className={`group-pill g-${role}`}>{GROUP_LABEL[role]}</span>}
      {p.streaming && !p.isLocal && canWatch && (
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
        {p.silenced ? (
          <span title="Silenziato da un moderatore">
            <ShieldBan size={16} className="bad" />
          </span>
        ) : p.deafened ? (
          <HeadphoneOff size={16} className="bad" />
        ) : p.muted ? (
          <MicOff size={16} className="bad" />
        ) : null}
        <QualityIcon q={p.quality} />
        {p.link && <LinkBadge link={p.link} />}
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
          <ModTools p={p} />
        </div>
      )}
    </div>
  );
}

/** come arriva la voce di questa persona: in locale, via VPN, diretta o via server */
function LinkBadge({ link }: { link: import('../lib/p2p').LinkInfo }) {
  if (link.state === 'prova') return null;
  if (link.state === 'server')
    return (
      <span
        className="link-badge small dim"
        title={
          link.rtt !== null
            ? `Collegamento diretto possibile (${link.rtt} ms) ma il server è più veloce: si passa dal server.`
            : 'Nessun collegamento diretto possibile: la voce passa dal server.'
        }
      >
        ☁️ via server
      </span>
    );
  const label = link.via === 'lan' ? '🏠 In locale' : link.via === 'vpn' ? '🔒 Via VPN' : '⚡ Diretto';
  const title =
    link.via === 'lan'
      ? 'Siete sulla stessa rete: la sua voce arriva direttamente, senza passare da internet.'
      : link.via === 'vpn'
        ? 'La sua voce arriva per la vostra VPN (es. Tailscale): più veloce che dal server.'
        : 'La sua voce arriva direttamente da lui via internet: più veloce che dal server.';
  return (
    <span className="link-badge small direct" title={title}>
      {label}
      {link.rtt !== null && ` · ${link.rtt} ms`}
    </span>
  );
}

/** strumenti del moderatore sulla scheda: sposta in un altro canale, silenzia/riattiva, scollega */
function ModTools({ p }: { p: VoiceParticipant }) {
  const me = useApp((s) => s.me);
  const channels = useApp((s) => s.channels);
  const channelId = useApp((s) => s.channelId);
  const role = useApp((s) => s.users.find((u) => u.id === p.id)?.role);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmKick, setConfirmKick] = useState(false);
  if (!me || !me.perms.moderate || !role || !canModerate(me.role, role)) return null;
  const others = channels.filter((c) => c.id !== channelId);
  const run = (f: Promise<unknown>, ok: string) => {
    setMsg(null);
    f.then(() => setMsg(ok)).catch((e: unknown) => setMsg(e instanceof ApiError ? (e.userMessage ?? 'Non riuscito') : 'Non riuscito'));
  };
  return (
    <div className="mod-tools">
      <span className="small dim">Moderazione</span>
      {others.length > 0 && (
        <select
          value=""
          onChange={(e) => e.target.value && run(api.modMove(p.id, e.target.value), 'Spostato.')}
          aria-label="Sposta in un altro canale"
        >
          <option value="">Sposta in…</option>
          {others.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      )}
      <div className="row">
        <button onClick={() => run(api.modSilence(p.id, !p.silenced), p.silenced ? 'Può di nuovo parlare.' : 'Silenziato.')}>
          {p.silenced ? 'Riattiva microfono' : 'Silenzia'}
        </button>
        <button
          className="danger"
          onClick={() => {
            if (!confirmKick) return setConfirmKick(true);
            setConfirmKick(false);
            run(api.modKick(p.id), 'Scollegato.');
          }}
        >
          {confirmKick ? 'Confermi?' : 'Scollega'}
        </button>
      </div>
      {msg && <span className="small dim">{msg}</span>}
    </div>
  );
}

/** avviso dentro il canale (es. «X ti ha spostato qui»): sparisce da solo */
function ChannelNotice({ text }: { text: string }) {
  const set = useApp((s) => s.set);
  useEffect(() => {
    const t = setTimeout(() => set({ notice: undefined }), 8000);
    return () => clearTimeout(t);
  }, [text, set]);
  return (
    <p className="notice" onClick={() => set({ notice: undefined })}>
      {text}
    </p>
  );
}

function WelcomeLogo() {
  const group = useApp((s) => s.group);
  return (
    <>
      <img className={group.icon ? 'group-icon big' : ''} src={group.icon ? `/avatars/${group.icon}` : '/logo.svg'} alt="" width={group.icon ? 160 : 72} height={group.icon ? 160 : 72} />
      <h2>{group.name ?? 'Benvenuto su Brusio'}</h2>
    </>
  );
}
