import { useState } from 'react';
import { ChevronDown, ChevronUp, Headphones, HeadphoneOff, Mic, MicOff, PhoneOff, Settings, Volume2 } from 'lucide-react';
import { useApp } from '../lib/store';
import { join, leave, setDeafened, setMuted } from '../lib/voice';
import { Avatar } from './Avatar';
import { Name } from './Name';
import { ShareButton } from './Stream';
import { useName } from '../lib/names';

export function Sidebar() {
  const channels = useApp((s) => s.channels);
  const presence = useApp((s) => s.presence);
  const channelId = useApp((s) => s.channelId);
  const participants = useApp((s) => s.participants);
  // sul telefono, quando sono in un canale, l'elenco dei canali si chiude in un pulsante
  const [navOpen, setNavOpen] = useState(false);
  const current = channels.find((c) => c.id === channelId);
  const group = useApp((s) => s.group);

  return (
    <aside className={`sidebar ${channelId && !navOpen ? 'nav-collapsed' : ''}`}>
      <header className="brand">
        <img className={group.icon ? 'group-icon' : ''} src={group.icon ? `/avatars/${group.icon}` : '/logo.svg'} alt="" width={28} height={28} />
        <span>{group.name ?? 'Brusio'}</span>
        {current && (
          <button className="nav-toggle only-mobile" onClick={() => setNavOpen((o) => !o)}>
            {navOpen ? 'Chiudi' : 'Canali'} {navOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>
        )}
      </header>

      <nav className="channels">
        <div className="section-title">Canali vocali</div>
        {channels.map((ch) => {
          const here = ch.id === channelId;
          // nel mio canale uso i dati in tempo reale di LiveKit, negli altri le presenze del server
          const members = here
            ? participants.map((p) => ({ userId: p.id, displayName: p.name, muted: p.muted, deafened: p.deafened, speaking: p.speaking, streaming: p.streaming }))
            : (presence[ch.id] ?? []).map((m) => ({ ...m, speaking: false, streaming: false }));
          return (
            <div key={ch.id} className={`channel ${here ? 'active' : ''}`}>
              <button className="channel-name" onClick={() => !here && (setNavOpen(false), void join(ch.id))} title={here ? 'Ci sei dentro' : 'Entra'}>
                {ch.icon ? <img className="ch-icon" src={`/avatars/${ch.icon}`} alt="" width={20} height={20} /> : <Volume2 size={16} />}
                <span>{ch.name}</span>
                {members.length > 0 && <span className="count">{members.length}</span>}
              </button>
              {members.length > 0 && (
                <ul className="members">
                  {members.map((m) => (
                    <li key={m.userId} className={m.speaking ? 'speaking' : ''}>
                      <MemberAvatar userId={m.userId} name={m.displayName} speaking={m.speaking} />
                      <Name className="member-name" userId={m.userId} fallback={m.displayName} />
                      {m.deafened ? <HeadphoneOff size={14} className="dim" /> : m.muted ? <MicOff size={14} className="dim" /> : null}
                      {m.streaming && <span className="live-pill">LIVE</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </nav>

      <VoiceStatus />
      <UserBar />
    </aside>
  );
}

function VoiceStatus() {
  const conn = useApp((s) => s.conn);
  const channelId = useApp((s) => s.channelId);
  const channels = useApp((s) => s.channels);
  const err = useApp((s) => s.connError);
  if (conn === 'idle') return null;
  const name = channels.find((c) => c.id === channelId)?.name;
  const label =
    conn === 'connecting' ? 'Connessione…' : conn === 'reconnecting' ? 'Riconnessione…' : conn === 'error' ? 'Errore' : 'Connesso';
  return (
    <div className={`voice-status ${conn}`}>
      <div>
        <div className="voice-label">{label}</div>
        <div className="dim small">{conn === 'error' ? err : name}</div>
      </div>
      {conn !== 'error' && (
        <button className="icon danger" onClick={() => void leave()} title="Esci dal canale">
          <PhoneOff size={18} />
        </button>
      )}
      <ShareButton />
    </div>
  );
}

function UserBar() {
  const me = useApp((s) => s.me)!;
  const muted = useApp((s) => s.muted);
  const deafened = useApp((s) => s.deafened);
  const localOpen = useApp((s) => s.localOpen);
  const inRoom = useApp((s) => s.conn === 'connected');
  const set = useApp((s) => s.set);
  const canSpeak = useApp((s) => s.canSpeak);
  const silenced = useApp((s) => !!s.participants.find((p) => p.isLocal)?.silenced);
  const speaking = inRoom && localOpen && !muted && canSpeak;
  const micTitle = !inRoom || canSpeak ? (muted ? 'Riattiva microfono' : 'Muta microfono') : silenced ? 'Silenziato da un moderatore' : 'Il tuo gruppo può solo ascoltare';

  return (
    <div className="userbar">
      <Avatar name={me.displayName} userId={me.id} size={32} speaking={speaking} />
      <div className="userbar-name">
        <div>{me.displayName}</div>
        <div className="dim small">@{me.username}</div>
      </div>
      <button
        className={`icon ${muted || (inRoom && !canSpeak) ? 'off' : ''}`}
        disabled={inRoom && !canSpeak}
        onClick={() => void setMuted(!muted)}
        title={micTitle}
      >
        {muted || (inRoom && !canSpeak) ? <MicOff size={18} /> : <Mic size={18} />}
      </button>
      <button className={`icon ${deafened ? 'off' : ''}`} onClick={() => void setDeafened(!deafened)} title={deafened ? 'Riattiva audio' : 'Disattiva audio (deafen)'}>
        {deafened ? <HeadphoneOff size={18} /> : <Headphones size={18} />}
      </button>
      <button className="icon" onClick={() => set({ settingsOpen: true })} title="Impostazioni">
        <Settings size={18} />
      </button>
    </div>
  );
}

function MemberAvatar({ userId, name, speaking }: { userId: string; name: string; speaking: boolean }) {
  return <Avatar name={useName(userId, name)} userId={userId} size={22} speaking={speaking} />;
}
