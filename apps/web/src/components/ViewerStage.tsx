// Vista del secondo dispositivo quando serve solo per guardare lo stream.
import { MonitorPlay, MonitorSmartphone, X } from 'lucide-react';
import { useApp } from '../lib/store';
import { join } from '../lib/voice';
import { myOtherChannel, startViewer, stopViewer, viewerWatch } from '../lib/viewer';
import { Name } from './Name';
import { StreamStage } from './Stream';

export function ViewerStage() {
  const v = useApp((s) => s.viewer);
  const watching = useApp((s) => s.watching);
  if (!v) return null;
  return (
    <main className="main call viewer">
      <div className="viewer-bar">
        <MonitorSmartphone size={18} className="ok" />
        <span className="small grow">
          <strong>Qui guardi solo lo stream.</strong> <span className="dim">Parli e ascolti dall’altro dispositivo.</span>
        </span>
        <button onClick={() => void join(v.channelId, true)}>Parla da qui</button>
        <button className="icon" title="Chiudi" onClick={() => void stopViewer()}>
          <X size={18} />
        </button>
      </div>
      {(v.streams.length > 1 || (v.streams.length === 1 && !watching)) && (
        <div className="viewer-pick">
          {v.streams.map((s) => (
            <button key={s.id} className={watching === s.id ? 'primary' : ''} onClick={() => viewerWatch(s.id)}>
              📺 <Name userId={s.id} fallback={s.name} />
            </button>
          ))}
        </div>
      )}
      <StreamStage />
      {!watching && (
        <div className="viewer-wait">
          <MonitorPlay size={44} className="dim" />
          <p className="dim">
            {v.conn === 'connecting' ? 'Mi collego…' : v.streams.length ? 'Scegli quale stream guardare.' : 'Nessuno sta trasmettendo. Appena qualcuno condivide lo schermo lo vedi qui.'}
          </p>
        </div>
      )}
      {watching && (
        <p className="dim small viewer-tip">
          L’audio del gioco esce da qui. Se usi le casse, il microfono dell’altro dispositivo può riprenderlo: meglio le cuffie o il volume
          basso.
        </p>
      )}
    </main>
  );
}

/** nella pagina di benvenuto: sono in voce da un altro dispositivo, questo può fare da schermo */
export function ViewerOffer() {
  const presence = useApp((s) => s.presence);
  const channels = useApp((s) => s.channels);
  const ch = channels.find((c) => c.id === (presence ? myOtherChannel() : null));
  if (!ch?.perms.watch) return null;
  return (
    <div className="viewer-offer">
      <p>
        Sei in «{ch.name}» da un altro dispositivo.
      </p>
      <button className="primary" onClick={() => void startViewer(ch.id)}>
        <MonitorPlay size={16} /> Guarda qui lo stream
      </button>
    </div>
  );
}
