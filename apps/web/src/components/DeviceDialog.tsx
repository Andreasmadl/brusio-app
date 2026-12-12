import { MonitorSmartphone } from 'lucide-react';
import { useApp } from '../lib/store';
import { join } from '../lib/voice';
import { startViewer } from '../lib/viewer';

/** «Sei già collegato da un altro dispositivo: usare questo?» */
export function DeviceDialog() {
  const t = useApp((s) => s.takeover);
  const channels = useApp((s) => s.channels);
  const set = useApp((s) => s.set);
  const viewing = useApp((s) => !!s.viewer);
  if (!t) return null;
  const canWatch = !viewing && !!channels.find((c) => c.id === t.otherChannelId)?.perms.watch;
  const other = channels.find((c) => c.id === t.otherChannelId)?.name ?? 'un canale';
  const target = channels.find((c) => c.id === t.channelId)?.name ?? 'il canale';
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && set({ takeover: undefined })}>
      <div className="modal small-modal" role="dialog" aria-label="Altro dispositivo">
        <div className="modal-body settings" style={{ paddingTop: 22 }}>
          <div className="row" style={{ justifyContent: 'flex-start', gap: 12 }}>
            <MonitorSmartphone size={28} className="ok" />
            <h2 style={{ fontSize: '1.1rem' }}>Sei già collegato da un altro dispositivo</h2>
          </div>
          <p className="dim">
            Sull'altro dispositivo sei in «{other}».{' '}
            {t.otherChannelId === t.channelId ? 'Vuoi usare questo dispositivo?' : `Vuoi usare questo ed entrare in «${target}»?`} L'altro
            verrà scollegato.
          </p>
          {canWatch && (
            <p className="dim">Oppure continua a parlare dall’altro e usa questo solo per guardare lo stream.</p>
          )}
          <div className="row wrap" style={{ justifyContent: 'flex-end' }}>
            <button onClick={() => set({ takeover: undefined })}>Annulla</button>
            {canWatch && <button onClick={() => void startViewer(t.otherChannelId)}>Solo lo stream</button>}
            <button className="primary" autoFocus onClick={() => void join(t.channelId, true)}>
              Usa questo
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
