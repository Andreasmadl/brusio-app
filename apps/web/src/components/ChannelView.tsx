import { useEffect, useRef, useState } from 'react';
import { Headphones, HeadphoneOff, Mic, MicOff, PhoneOff, ShieldBan, Users, Volume2, Monitor, MonitorOff, Video, VideoOff, Music2 } from 'lucide-react';
import { useApp, useSettings, type VoiceParticipant } from '../lib/store';
import { cameraTrack, canShareScreen, join, leave, setCamera, setDeafened, setMuted, startSharing, stopSharing, stopWatching, watch } from '../lib/voice';
import { StreamStage } from './Stream';
import { ViewerOffer, ViewerStage } from './ViewerStage';
import { Avatar } from './Avatar';
import { Name } from './Name';
import { useName } from '../lib/names';
import { useNameColor } from '../lib/roles';
import { Soundboard } from './Soundboard';
import { MemberList } from './MemberList';

export function ChannelView() {
  const channelId = useApp((s) => s.channelId);
  const channels = useApp((s) => s.channels);
  const participants = useApp((s) => s.participants);
  const conn = useApp((s) => s.conn);
  const notice = useApp((s) => s.notice);
  const listOpen = useSettings((s) => s.settings.memberListOpen);
  const patch = useSettings((s) => s.patch);
  const viewer = useApp((s) => s.viewer);
  const channel = channels.find((c) => c.id === (viewer?.channelId ?? channelId));

  const header = (
    <header className="main-header">
      {channel ? (
        <>
          {channel.icon ? <img className="ch-icon" src={`/avatars/${channel.icon}`} alt="" width={24} height={24} /> : <Volume2 size={22} className="dim" />}
          <h2>{channel.name}</h2>
          {channel.status && <span className="hdr-status">{channel.status}</span>}
        </>
      ) : (
        <h2>Benvenuto</h2>
      )}
      <div className="spacer" />
      <SoundToast />
      <button className={`icon hdr-btn ${listOpen ? 'on' : ''}`} title={listOpen ? 'Nascondi l’elenco dei membri' : 'Mostra l’elenco dei membri'} onClick={() => patch({ memberListOpen: !listOpen })}>
        <Users size={20} />
      </button>
    </header>
  );

  return (
    <div className="main-wrap">
      {header}
      <div className="main-body">
        {viewer ? (
          <ViewerStage />
        ) : !channel ? (
          <main className="main empty">
            <WelcomeLogo />
            {notice && <p className="notice">{notice}</p>}
            <ViewerOffer />
            <p className="dim">Scegli un canale vocale a sinistra per entrare.</p>
            {channels.find((c) => c.perms.join) && (
              <button className="primary" onClick={() => void join(channels.find((c) => c.perms.join)!.id)}>
                Entra in «{channels.find((c) => c.perms.join)!.name}»
              </button>
            )}
          </main>
        ) : (
          <main className="main call">
            {notice && <ChannelNotice text={notice} />}
            <StreamStage />
            <section className={`grid n${Math.min(participants.length, 9)}`}>
              {conn !== 'connected' && participants.length === 0 && <p className="dim">Connessione…</p>}
              {participants.map((p) => (
                <Tile key={p.id} p={p} />
              ))}
            </section>
            <CallBar />
            <Soundboard />
          </main>
        )}
        {listOpen && <MemberList />}
      </div>
    </div>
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

/** riquadro di una persona: webcam o avatar, nome in basso, anello verde quando parla */
function Tile({ p }: { p: VoiceParticipant }) {
  const shown = useName(p.id, p.name);
  const color = useNameColor(p.id);
  const watching = useApp((s) => s.watching);
  const canWatch = useApp((s) => !!s.channels.find((c) => c.id === s.channelId)?.perms.watch);
  const tick = useApp((s) => s.videoTick);
  const vidRef = useRef<HTMLVideoElement>(null);
  const mutedLocal = useSettings((s) => s.settings.mutedUsers.includes(p.id));
  const vol = useSettings((s) => s.settings.userVolumes[p.id] ?? 1);
  useEffect(() => {
    const t = p.camera ? cameraTrack(p.id) : undefined;
    const el = vidRef.current;
    if (!t || !el) return;
    t.attach(el);
    return () => void t.detach(el);
  }, [p.camera, p.id, tick]);

  return (
    <div
      className={`tile ${p.speaking ? 'speaking' : ''} ${p.camera ? 'has-video' : ''}`}
      onClick={(e) => useApp.getState().set({ profile: { userId: p.id, x: e.clientX + 10, y: e.clientY - 60 }, menu: null })}
      onContextMenu={(e) => {
        e.preventDefault();
        useApp.getState().set({ menu: { kind: 'user', userId: p.id, x: e.clientX, y: e.clientY }, profile: null });
      }}
      style={{ ['--tile-bg' as string]: color ? `${color}22` : undefined }}
    >
      {p.camera ? <video ref={vidRef} autoPlay playsInline muted className={p.isLocal ? 'mirror' : ''} /> : <Avatar name={shown} userId={p.id} size={88} speaking={p.speaking} />}
      {p.streaming && !p.isLocal && canWatch && (
        <button
          className={`watch-btn ${watching === p.id ? 'on' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            void (watching === p.id ? stopWatching() : watch(p.id));
          }}
        >
          {watching === p.id ? 'Smetti di guardare' : '📺 Guarda la diretta'}
        </button>
      )}
      <div className="tile-name">
        {(p.silenced || p.muted || p.deafened || p.serverDeafened || mutedLocal) && (
          <span className="tile-icons">
            {p.silenced ? <ShieldBan size={14} /> : p.muted ? <MicOff size={14} /> : null}
            {(p.deafened || p.serverDeafened) && <HeadphoneOff size={14} />}
            {mutedLocal && <span title="L’hai silenziato tu">🔇</span>}
          </span>
        )}
        <span className="tn-text">{shown}</span>
        {p.isLocal && <span className="dim"> (tu)</span>}
        {p.streaming && <span className="live-pill">LIVE</span>}
      </div>
      <div className="tile-info">
        {p.streaming && p.watchers.length > 0 && <Watchers ids={p.watchers} />}
        {p.link && <LinkBadge link={p.link} />}
        {p.ping !== null && (
          <span className={`ping ${p.ping > 120 ? 'bad' : p.ping > 60 ? 'warn' : ''}`} title="Ping verso il server (andata e ritorno)">
            {p.ping} ms
          </span>
        )}
        {!p.isLocal && vol !== 1 && <span>{Math.round(vol * 100)}%</span>}
      </div>
    </div>
  );
}

/** quanti guardano la diretta (passandoci sopra: chi) */
function Watchers({ ids }: { ids: string[] }) {
  const users = useApp((s) => s.users);
  const nick = useApp((s) => s.nicknames);
  return <span title={`Guarda: ${ids.map((id) => nick[id] ?? users.find((u) => u.id === id)?.displayName ?? '?').join(', ')}`}>👁 {ids.length}</span>;
}

/** barra dei comandi sotto i riquadri, come nelle chiamate di Discord */
function CallBar() {
  const muted = useApp((s) => s.muted);
  const deafened = useApp((s) => s.deafened);
  const canSpeak = useApp((s) => s.canSpeak);
  const cameraOn = useApp((s) => s.cameraOn);
  const sharing = useApp((s) => s.sharing);
  const sbOpen = useApp((s) => s.soundboardOpen);
  const ch = useApp((s) => s.channels.find((c) => c.id === s.channelId));
  const conn = useApp((s) => s.conn);
  const set = useApp((s) => s.set);
  const [err, setErr] = useState<string | null>(null);
  if (conn !== 'connected' || !ch) return null;
  return (
    <div className="call-bar">
      {err && <span className="error small cb-err">{err}</span>}
      <button className={`cb ${muted || !canSpeak ? 'off' : ''}`} disabled={!canSpeak} onClick={() => void setMuted(!muted)} title={muted ? 'Riattiva il microfono' : 'Silenzia il microfono'}>
        {muted || !canSpeak ? <MicOff size={22} /> : <Mic size={22} />}
      </button>
      <button className={`cb ${deafened ? 'off' : ''}`} onClick={() => void setDeafened(!deafened)} title={deafened ? 'Riattiva l’audio' : 'Disattiva l’audio'}>
        {deafened ? <HeadphoneOff size={22} /> : <Headphones size={22} />}
      </button>
      {ch.perms.share && (
        <button className={`cb ${cameraOn ? 'on' : ''}`} onClick={() => (setErr(null), setCamera(!cameraOn).catch(() => setErr('Webcam non disponibile.')))} title={cameraOn ? 'Spegni la webcam' : 'Accendi la webcam'}>
          {cameraOn ? <Video size={22} /> : <VideoOff size={22} />}
        </button>
      )}
      {ch.perms.share && canShareScreen() && (
        <button
          className={`cb ${sharing ? 'on' : ''}`}
          onClick={() => {
            setErr(null);
            (sharing ? stopSharing() : startSharing()).catch((e: unknown) => (e as { name?: string })?.name !== 'NotAllowedError' && setErr('Condivisione non riuscita.'));
          }}
          title={sharing ? 'Interrompi la diretta' : 'Condividi lo schermo (per l’audio del gioco: «Schermo intero» + «Condividi audio»)'}
        >
          {sharing ? <MonitorOff size={22} /> : <Monitor size={22} />}
        </button>
      )}
      <button className={`cb ${sbOpen ? 'on' : ''}`} onClick={() => set({ soundboardOpen: !sbOpen })} title="Soundboard (Ctrl+Maiusc+S)">
        <Music2 size={22} />
      </button>
      <button className="cb leave" onClick={() => void leave()} title="Esci dal canale">
        <PhoneOff size={22} />
      </button>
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
      <img className={group.icon ? 'group-icon big' : ''} src={group.icon ? `/avatars/${group.icon}` : '/logo.svg'} alt="" width={group.icon ? 140 : 72} height={group.icon ? 140 : 72} />
      <h1 className="welcome-title">{group.name ?? 'Benvenuto su Brusio'}</h1>
    </>
  );
}
