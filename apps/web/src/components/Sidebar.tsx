// Colonna a sinistra in stile Discord: nome del gruppo, canali vocali con chi c'è dentro,
// pannello «Voce connessa» e la mia barra (stato, microfono, cuffie, impostazioni).
import { useState, type DragEvent } from 'react';
import {
  ChevronDown,
  Headphones,
  HeadphoneOff,
  Lock,
  Mic,
  MicOff,
  Monitor,
  MonitorOff,
  Music2,
  PhoneOff,
  Settings,
  ShieldBan,
  Signal,
  Video,
  VideoOff,
  Volume2,
  Megaphone,
} from 'lucide-react';
import type { UserStatus } from '@brusio/shared';
import { api, ApiError } from '../lib/api';
import { ViewerOffer } from './ViewerStage';
import { useApp, useSettings } from '../lib/store';
import { join, leave, setCamera, setDeafened, setMuted, setPriority, startSharing, stopSharing, canShareScreen } from '../lib/voice';
import { Avatar, AvatarStatus, STATUS_LABEL } from './Avatar';
import { Name } from './Name';
import { useName } from '../lib/names';
import { useNameColor } from '../lib/roles';

type Member = {
  userId: string;
  displayName: string;
  muted: boolean;
  deafened: boolean;
  speaking: boolean;
  streaming: boolean;
  camera: boolean;
  silenced: boolean;
  serverDeafened: boolean;
};

const openMenu = (e: React.MouseEvent, m: { kind: 'user'; userId: string } | { kind: 'channel'; channelId: string }) => {
  e.preventDefault();
  e.stopPropagation();
  useApp.getState().set({ menu: { ...m, x: e.clientX, y: e.clientY }, profile: null });
};

export function Sidebar() {
  const channels = useApp((s) => s.channels);
  const presence = useApp((s) => s.presence);
  const channelId = useApp((s) => s.channelId);
  const participants = useApp((s) => s.participants);
  const group = useApp((s) => s.group);
  const me = useApp((s) => s.me)!;
  const viewing = useApp((s) => !!s.viewer);
  const inCall = !!channelId || viewing; // su telefono: elenco chiuso, si vede la chiamata o lo stream
  const [navOpen, setNavOpen] = useState(false);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  function tryJoin(id: string) {
    const s = useApp.getState();
    if (id === s.channelId) return;
    if (s.channelId && useSettings.getState().settings.confirmSwitch) {
      if (!confirm('Vuoi passare a un altro canale vocale?')) return;
    }
    setNavOpen(false);
    void join(id);
  }

  function onDrop(e: DragEvent, chId: string) {
    e.preventDefault();
    setDragOver(null);
    const uid = e.dataTransfer.getData('text/brusio-user');
    if (!uid) return;
    setErr(null);
    api.modMove(uid, chId).catch((x: unknown) => setErr(x instanceof ApiError ? (x.userMessage ?? 'Spostamento non riuscito') : 'Spostamento non riuscito'));
  }

  return (
    <aside className={`sidebar ${inCall && !navOpen ? 'nav-collapsed' : ''}`}>
      <header className="side-head">
        <span className="side-title">{group.name ?? 'Brusio'}</span>
        {inCall && (
          <button className="nav-toggle only-mobile" onClick={() => setNavOpen((o) => !o)} aria-label="Mostra i canali">
            Canali <ChevronDown size={16} style={{ transform: navOpen ? 'rotate(180deg)' : undefined }} />
          </button>
        )}
      </header>

      <nav className="channels">
        {!inCall && (
          <div className="only-mobile offer-mobile">
            <ViewerOffer />
          </div>
        )}
        <div className="cat">
          <ChevronDown size={12} /> Canali vocali
        </div>
        {channels.map((ch) => {
          const here = ch.id === channelId;
          const members: Member[] = here
            ? participants.map((p) => ({
                userId: p.id,
                displayName: p.name,
                muted: p.muted,
                deafened: p.deafened,
                speaking: p.speaking,
                streaming: p.streaming,
                camera: p.camera,
                silenced: p.silenced,
                serverDeafened: p.serverDeafened,
              }))
            : (presence[ch.id] ?? []).map((m) => ({ ...m, speaking: false, silenced: m.serverMuted }));
          const canDrop = ch.perms.moveMembers && ch.perms.join;
          return (
            <div
              key={ch.id}
              className={`channel ${here ? 'active' : ''} ${dragOver === ch.id ? 'drop' : ''}`}
              onDragOver={(e) => {
                if (!canDrop || !e.dataTransfer.types.includes('text/brusio-user')) return;
                e.preventDefault();
                setDragOver(ch.id);
              }}
              onDragLeave={() => setDragOver((d) => (d === ch.id ? null : d))}
              onDrop={(e) => onDrop(e, ch.id)}
            >
              <button
                className="channel-row"
                onClick={() => ch.perms.join && tryJoin(ch.id)}
                onContextMenu={(e) => openMenu(e, { kind: 'channel', channelId: ch.id })}
                title={ch.perms.join ? (here ? 'Ci sei dentro' : 'Entra') : 'Non puoi entrare qui'}
              >
                {ch.icon ? <img className="ch-icon" src={`/avatars/${ch.icon}`} alt="" width={20} height={20} /> : <Volume2 size={18} className="ch-glyph" />}
                <span className="ch-name">{ch.name}</span>
                {ch.private && <Lock size={12} className="dim" />}
                {ch.userLimit > 0 && (
                  <span className="limit" title={`${members.length} su ${ch.userLimit} posti`}>
                    <span>{String(members.length).padStart(2, '0')}</span>
                    <span>{String(ch.userLimit).padStart(2, '0')}</span>
                  </span>
                )}
              </button>
              {ch.status && <div className="ch-status">{ch.status}</div>}
              {members.length > 0 && (
                <ul className="members">
                  {members.map((m) => (
                    <MemberRow key={m.userId} m={m} draggable={me.perms.moveMembers || channels.some((c) => c.perms.moveMembers)} />
                  ))}
                </ul>
              )}
            </div>
          );
        })}
        {err && <p className="error small side-err">{err}</p>}
      </nav>

      <VoicePanel />
      <UserPanel />
    </aside>
  );
}

function MemberRow({ m, draggable }: { m: Member; draggable: boolean }) {
  const name = useName(m.userId, m.displayName);
  const color = useNameColor(m.userId);
  const isMe = useApp((s) => s.me?.id === m.userId);
  return (
    <li
      className={m.speaking ? 'speaking' : ''}
      draggable={draggable && !isMe}
      onDragStart={(e) => e.dataTransfer.setData('text/brusio-user', m.userId)}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        useApp.getState().set({ profile: { userId: m.userId, x: r.right + 8, y: r.top - 40 }, menu: null });
      }}
      onContextMenu={(e) => openMenu(e, { kind: 'user', userId: m.userId })}
    >
      <Avatar name={name} userId={m.userId} size={24} speaking={m.speaking} />
      <Name className="member-name" userId={m.userId} fallback={m.displayName} style={{ color: m.speaking ? undefined : color }} />
      <span className="m-icons">
        {m.streaming && <span className="live-pill">LIVE</span>}
        {m.camera && <Video size={14} />}
        {m.silenced ? (
          <span title="Silenziato da un moderatore">
            <ShieldBan size={14} className="bad" />
          </span>
        ) : m.muted ? (
          <MicOff size={14} className="bad" />
        ) : null}
        {m.serverDeafened ? (
          <span title="Audio disattivato da un moderatore">
            <HeadphoneOff size={14} className="bad" />
          </span>
        ) : m.deafened ? (
          <HeadphoneOff size={14} className="bad" />
        ) : null}
      </span>
    </li>
  );
}

/** «Voce connessa»: stato, ping, canale, e i pulsanti video / schermo / soundboard / esci */
function VoicePanel() {
  const conn = useApp((s) => s.conn);
  const channelId = useApp((s) => s.channelId);
  const ch = useApp((s) => s.channels.find((c) => c.id === s.channelId));
  const group = useApp((s) => s.group);
  const err = useApp((s) => s.connError);
  const ping = useApp((s) => s.participants.find((p) => p.isLocal)?.ping ?? null);
  if (conn === 'idle') return null;
  const label = conn === 'connecting' ? 'Connessione…' : conn === 'reconnecting' ? 'Riconnessione…' : conn === 'error' ? 'Errore' : 'Voce connessa';
  return (
    <div className={`voice-panel ${conn}`}>
      <div className="vp-top">
        <Signal size={16} className="vp-signal" />
        <div className="vp-text">
          <div className="vp-label" title={ping !== null ? `Ping ${ping} ms` : undefined}>
            {label}
            {ping !== null && conn === 'connected' && <span className="vp-ping"> · {ping} ms</span>}
          </div>
          <div className="vp-where">{conn === 'error' ? err : `${ch?.name ?? ''} / ${group.name ?? 'Brusio'}`}</div>
        </div>
        <button className="icon" onClick={() => void leave()} title="Esci dal canale">
          <PhoneOff size={18} />
        </button>
      </div>
      {conn === 'connected' && channelId && <VoiceButtons />}
    </div>
  );
}

export function VoiceButtons({ big = false }: { big?: boolean }) {
  const ch = useApp((s) => s.channels.find((c) => c.id === s.channelId));
  const cameraOn = useApp((s) => s.cameraOn);
  const sharing = useApp((s) => s.sharing);
  const priorityOn = useApp((s) => s.priorityOn);
  const sbOpen = useApp((s) => s.soundboardOpen);
  const set = useApp((s) => s.set);
  const [err, setErr] = useState<string | null>(null);
  if (!ch) return null;
  const share = () => {
    setErr(null);
    (sharing ? stopSharing() : startSharing()).catch((e: unknown) => {
      const n = (e as { name?: string })?.name;
      setErr(n === 'NotAllowedError' ? null : 'Non sono riuscito a condividere lo schermo.');
    });
  };
  const cam = () => {
    setErr(null);
    setCamera(!cameraOn).catch(() => setErr('Webcam non disponibile.'));
  };
  return (
    <>
      <div className={`vp-buttons ${big ? 'big' : ''}`}>
        {ch.perms.share && (
          <button className={cameraOn ? 'on' : ''} onClick={cam} title={cameraOn ? 'Spegni la webcam' : 'Accendi la webcam'}>
            {cameraOn ? <VideoOff size={18} /> : <Video size={18} />}
          </button>
        )}
        {ch.perms.share && canShareScreen() && (
          <button
            className={sharing ? 'on live' : ''}
            onClick={share}
            title={sharing ? 'Interrompi la diretta' : 'Condividi lo schermo (per l\'audio del gioco: «Schermo intero» + «Condividi audio»)'}
          >
            {sharing ? <MonitorOff size={18} /> : <Monitor size={18} />}
          </button>
        )}
        <button className={sbOpen ? 'on' : ''} onClick={() => set({ soundboardOpen: !sbOpen })} title="Soundboard">
          <Music2 size={18} />
        </button>
        {ch.perms.priority && (
          <button className={priorityOn ? 'on' : ''} onClick={() => void setPriority(!priorityOn)} title="Parla con priorità: quando parli, gli altri si abbassano">
            <Megaphone size={18} />
          </button>
        )}
      </div>
      {err && <p className="error small vp-err">{err}</p>}
    </>
  );
}

const STATUSES: { v: UserStatus; label: string; hint?: string }[] = [
  { v: 'online', label: 'Online' },
  { v: 'idle', label: 'Inattivo' },
  { v: 'dnd', label: 'Non disturbare', hint: 'Niente suoni di notifica' },
  { v: 'invisible', label: 'Invisibile', hint: 'Gli altri ti vedono offline' },
];

function UserPanel() {
  const me = useApp((s) => s.me)!;
  const muted = useApp((s) => s.muted);
  const deafened = useApp((s) => s.deafened);
  const localOpen = useApp((s) => s.localOpen);
  const inRoom = useApp((s) => s.conn === 'connected');
  const canSpeak = useApp((s) => s.canSpeak);
  const set = useApp((s) => s.set);
  const silenced = useApp((s) => !!s.participants.find((p) => p.isLocal)?.silenced);
  const viewing = useApp((s) => !!s.viewer);
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(me.customStatus ?? '');
  const [emoji, setEmoji] = useState(me.customEmoji ?? '');
  const speaking = inRoom && localOpen && !muted && canSpeak;
  const micTitle = !inRoom || canSpeak ? (muted ? 'Riattiva microfono (Ctrl+Maiusc+M)' : 'Silenzia microfono (Ctrl+Maiusc+M)') : silenced ? 'Silenziato da un moderatore' : 'Qui puoi solo ascoltare';
  const shown = me.status === 'invisible' ? 'offline' : me.status;
  const save = (p: Parameters<typeof api.setStatus>[0]) => void api.setStatus(p).then((m) => set({ me: m })).catch(() => {});

  return (
    <div className="user-panel">
      <button className="up-me" onClick={() => setOpen((o) => !o)} title="Stato e profilo">
        <AvatarStatus name={me.displayName} userId={me.id} size={32} speaking={speaking} ring="var(--bg-panel)" />
        <span className="up-text">
          <span className="up-name">{me.displayName}</span>
          <span className="up-sub">{me.customStatus ? `${me.customEmoji ?? ''} ${me.customStatus}` : STATUS_LABEL[shown]}</span>
        </span>
      </button>
      {/* secondo dispositivo «solo stream»: questi tasti non fermerebbero il microfono dell'altro */}
      {!viewing && (
        <>
          <button
            className={`icon ${muted || (inRoom && !canSpeak) ? 'off' : ''}`}
            disabled={inRoom && !canSpeak}
            onClick={() => void setMuted(!muted)}
            title={micTitle}
          >
            {muted || (inRoom && !canSpeak) ? <MicOff size={20} /> : <Mic size={20} />}
          </button>
          <button className={`icon ${deafened ? 'off' : ''}`} onClick={() => void setDeafened(!deafened)} title={deafened ? 'Riattiva audio (Ctrl+Maiusc+D)' : 'Disattiva audio (Ctrl+Maiusc+D)'}>
            {deafened ? <HeadphoneOff size={20} /> : <Headphones size={20} />}
          </button>
        </>
      )}
      <button className="icon" onClick={() => set({ settingsOpen: true, settingsSection: undefined })} title="Impostazioni">
        <Settings size={20} />
      </button>
      {open && (
        <div className="status-pop" onMouseLeave={() => setOpen(false)}>
          <div className="sp-custom">
            <input className="sp-emoji" value={emoji} maxLength={4} placeholder="🙂" onChange={(e) => setEmoji(e.target.value)} aria-label="Emoji dello stato" />
            <input value={custom} maxLength={80} placeholder="Stato personalizzato…" onChange={(e) => setCustom(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save({ customStatus: custom || null, customEmoji: emoji || null })} />
          </div>
          <div className="row sp-actions">
            {(me.customStatus || me.customEmoji) && (
              <button className="link small" onClick={() => (setCustom(''), setEmoji(''), save({ customStatus: null, customEmoji: null }))}>
                togli
              </button>
            )}
            <span className="spacer" />
            <button className="primary small-btn" onClick={() => save({ customStatus: custom || null, customEmoji: emoji || null })}>
              Salva
            </button>
          </div>
          <div className="ctx-sep" />
          {STATUSES.map((s) => (
            <button key={s.v} className={`sp-item ${me.status === s.v ? 'on' : ''}`} onClick={() => (save({ status: s.v }), setOpen(false))}>
              <span className={`status-dot st-${s.v === 'invisible' ? 'offline' : s.v}`} />
              <span className="grow">
                {s.label}
                {s.hint && <span className="block small dim">{s.hint}</span>}
              </span>
            </button>
          ))}
          <div className="ctx-sep" />
          <button className="sp-item" onClick={() => (setOpen(false), set({ profile: { userId: me.id, x: 80, y: window.innerHeight - 560 } }))}>
            Il mio profilo
          </button>
        </div>
      )}
    </div>
  );
}
