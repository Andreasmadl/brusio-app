import { useEffect } from 'react';
import type { ServerEvent } from '@brusio/shared';
import { api, ApiError } from './lib/api';
import { refreshSounds, refreshUsers } from './lib/sounds';
import { refreshNicknames } from './lib/names';
import { useApp } from './lib/store';
import { Login } from './components/Login';
import { InvitePage } from './components/InvitePage';
import { Sidebar } from './components/Sidebar';
import { ChannelView } from './components/ChannelView';
import { SettingsModal } from './components/Settings';
import { DeviceDialog } from './components/DeviceDialog';
import { ContextMenu } from './components/ContextMenu';
import { ProfileCard } from './components/ProfileCard';
import { useSettings } from './lib/store';
import { join, lastActivity, setDeafened, setMuted, touchActivity } from './lib/voice';

export function App() {
  const me = useApp((s) => s.me);
  const settingsOpen = useApp((s) => s.settingsOpen);
  const set = useApp((s) => s.set);

  useEffect(() => {
    api
      .me()
      .then((m) => set({ me: m }))
      .catch(() => set({ me: null }));
  }, [set]);

  // flusso in tempo reale: canali e presenze
  const meId = me?.id;
  useEffect(() => {
    if (!meId) return;
    void api.group().then((group) => set({ group })).catch(() => {});
    const es = new EventSource('/api/events');
    const reload = () => {
      void api.roles().then((roles) => set({ roles })).catch(() => {});
      void refreshSounds().catch(() => {});
      void refreshUsers().catch(() => {});
      void refreshNicknames().catch(() => {});
    };
    es.onopen = reload; // anche dopo una riconnessione: potrei aver perso degli avvisi
    es.onmessage = (m) => {
      const ev = JSON.parse(m.data as string) as ServerEvent;
      if (ev.type === 'channels') set({ channels: ev.channels });
      else if (ev.type === 'presence') set({ presence: ev.presence });
      else if (ev.type === 'sounds') void refreshSounds().catch(() => {});
      else if (ev.type === 'users') void refreshUsers().catch(() => {});
      else if (ev.type === 'group') set({ group: ev.group });
      else if (ev.type === 'online') set({ online: ev.online });
      else if (ev.type === 'roles') void api.roles().then((roles) => set({ roles })).catch(() => {});
      else if (ev.type === 'perms') {
        // gruppo o permessi cambiati: rileggo chi sono (permessi) e gli altri (gruppi)
        void api.me().then((me) => set({ me })).catch(() => {});
        void refreshUsers().catch(() => {});
        void api.roles().then((roles) => set({ roles })).catch(() => {});
      }
    };
    es.onerror = () => {
      // se la sessione è scaduta torna al login
      api.me().catch((e) => e instanceof ApiError && e.status === 401 && set({ me: null }));
    };
    return () => es.close();
  }, [meId, set]);

  // scorciatoie: Ctrl/⌘+Maiusc+M microfono, +D audio, +S soundboard
  useEffect(() => {
    if (!meId) return;
    const onKey = (e: KeyboardEvent) => {
      touchActivity();
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey) return;
      const k = e.key.toLowerCase();
      const st = useApp.getState();
      if (k === 'm') void setMuted(!st.muted);
      else if (k === 'd') void setDeafened(!st.deafened);
      else if (k === 's' && st.channelId) set({ soundboardOpen: !st.soundboardOpen });
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [meId, set]);

  // inattivo dopo 10 minuti senza toccare niente (né parlare); canale AFK dopo il tempo scelto dall'admin
  useEffect(() => {
    if (!meId) return;
    let idle = false;
    const mark = () => touchActivity();
    window.addEventListener('pointermove', mark, { passive: true });
    window.addEventListener('pointerdown', mark, { passive: true });
    const t = setInterval(() => {
      const st = useApp.getState();
      const quiet = Date.now() - lastActivity;
      const nowIdle = quiet > 10 * 60_000 && !st.localOpen;
      if (nowIdle !== idle) {
        idle = nowIdle;
        void api.setIdle(idle);
      }
      const afk = st.group.afkChannelId;
      if (afk && st.channelId && st.channelId !== afk && st.conn === 'connected' && quiet > st.group.afkTimeoutMin * 60_000 && !st.sharing) {
        const ch = st.channels.find((c) => c.id === afk);
        if (ch?.perms.join) void join(afk).then(() => set({ notice: `Sei stato spostato in «${ch.name}» perché eri inattivo.` }));
      }
    }, 20_000);
    return () => {
      clearInterval(t);
      window.removeEventListener('pointermove', mark);
      window.removeEventListener('pointerdown', mark);
    };
  }, [meId, set]);

  // titolo della scheda: il nome del gruppo, se c'è
  const groupName = useApp((s) => s.group.name);
  useEffect(() => {
    document.title = groupName ? `${groupName} · Brusio` : 'Brusio';
  }, [groupName]);

  if (me === undefined) return <div className="splash"><img src="/logo.svg" alt="" width={56} /></div>;
  const invite = /^\/invito\/([A-Za-z0-9_-]{10,64})\/?$/.exec(location.pathname)?.[1];
  if (me === null) return invite ? <InvitePage token={invite} /> : <Login />;
  if (invite) history.replaceState(null, '', '/'); // già dentro: l'invito non serve

  return (
    <div className="layout">
      <ServerRail />
      <Sidebar />
      <ChannelView />
      {settingsOpen && <SettingsModal />}
      <DeviceDialog />
      <ContextMenu />
      <ProfileCard />
    </div>
  );
}

/** colonna stretta a sinistra con l'icona del gruppo (come la lista dei server di Discord) */
function ServerRail() {
  const group = useApp((s) => s.group);
  const set = useApp((s) => s.set);
  const canManage = useApp((s) => !!s.me && (s.me.perms.server || s.me.perms.roles || s.me.perms.channels || s.me.perms.users || s.me.perms.invites));
  const listOpen = useSettings((s) => s.settings.memberListOpen);
  return (
    <nav className="rail" aria-label="Gruppo">
      <button className="rail-item active" title={group.name ?? 'Brusio'} onClick={() => useSettings.getState().patch({ memberListOpen: !listOpen })}>
        <img src={group.icon ? `/avatars/${group.icon}` : '/logo.svg'} alt="" />
      </button>
      <div className="rail-sep" />
      {canManage && (
        <button className="rail-item add" title="Impostazioni del gruppo" onClick={() => set({ settingsOpen: true, settingsSection: 'server' })}>
          ⚙
        </button>
      )}
    </nav>
  );
}
