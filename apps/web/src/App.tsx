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
      else if (ev.type === 'perms') {
        // gruppo o permessi cambiati: rileggo chi sono (permessi) e gli altri (gruppi)
        void api.me().then((me) => set({ me })).catch(() => {});
        void refreshUsers().catch(() => {});
      }
    };
    es.onerror = () => {
      // se la sessione è scaduta torna al login
      api.me().catch((e) => e instanceof ApiError && e.status === 401 && set({ me: null }));
    };
    return () => es.close();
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
      <Sidebar />
      <ChannelView />
      {settingsOpen && <SettingsModal />}
      <DeviceDialog />
    </div>
  );
}
