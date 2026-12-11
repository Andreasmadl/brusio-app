import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { micEngine } from '../audio/engine';
import { LIMITS } from '@brusio/shared';
import { api, ApiError } from '../lib/api';
import { playFile, MIN_SOUND_VOLUME } from '../lib/sounds';
import { desktop, isDesktop, type DesktopInfo } from '../lib/desktop';
import { isInstalledApp, useInstallPrompt } from '../lib/pwa';
import { AccountSettings } from './AccountSettings';
import { AdminPanel } from './AdminPanel';
import { Name } from './Name';
import { useApp, useSettings, type Settings } from '../lib/store';
import { leave, setOutputDevice } from '../lib/voice';

const HOLDER = 'settings';
const canPickOutput = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;

export function SettingsModal() {
  const set = useApp((s) => s.set);
  const [tab, setTab] = useState<'audio' | 'sounds' | 'app' | 'account' | 'admin'>('audio');
  // la scheda di gestione la vede chi può fare almeno una cosa lì dentro
  const canManage = useApp((s) => !!s.me && (s.me.role === 'admin' || s.me.perms.invites || s.me.perms.channels || s.me.perms.users));
  const close = () => set({ settingsOpen: false });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal" role="dialog" aria-label="Impostazioni">
        <nav className="modal-tabs">
          <button className={tab === 'audio' ? 'active' : ''} onClick={() => setTab('audio')}>
            Voce e audio
          </button>
          <button className={tab === 'sounds' ? 'active' : ''} onClick={() => setTab('sounds')}>
            Suoni
          </button>
          <button className={tab === 'app' ? 'active' : ''} onClick={() => setTab('app')}>
            App
          </button>
          {canManage && (
            <button className={tab === 'admin' ? 'active' : ''} onClick={() => setTab('admin')}>
              Admin
            </button>
          )}
          <button className={tab === 'account' ? 'active' : ''} onClick={() => setTab('account')}>
            Account
          </button>
          <div className="spacer" />
          <button className="icon" onClick={close} title="Chiudi (Esc)">
            <X size={20} />
          </button>
        </nav>
        <div className="modal-body">
          {tab === 'audio' ? <AudioSettings /> : tab === 'sounds' ? <SoundSettings /> : tab === 'app' ? <AppSettings /> : tab === 'admin' ? <AdminPanel /> : <AccountSettings />}
        </div>
      </div>
    </div>
  );
}

function useDevices() {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    const load = () => navigator.mediaDevices.enumerateDevices().then(setDevices);
    void load();
    navigator.mediaDevices.addEventListener('devicechange', load);
    const t = setTimeout(load, 800); // dopo il permesso compaiono i nomi
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', load);
      clearTimeout(t);
    };
  }, []);
  return devices;
}

function AudioSettings() {
  const s = useSettings((x) => x.settings);
  const patch = useSettings((x) => x.patch);
  const devices = useDevices();
  const [micErr, setMicErr] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  // il microfono resta acceso finché le impostazioni sono aperte, così il misuratore funziona
  useEffect(() => {
    micEngine.acquire(HOLDER, useSettings.getState().settings).catch((e: Error) => setMicErr(e.message));
    return () => {
      micEngine.setMonitor(false);
      void micEngine.release(HOLDER);
    };
  }, []);

  function update(p: Partial<Settings>) {
    patch(p);
    const next = { ...useSettings.getState().settings };
    void micEngine.update(next).catch((e: Error) => setMicErr(e.message));
    if (p.outputDeviceId !== undefined) {
      void setOutputDevice(p.outputDeviceId);
      if (testing) micEngine.setMonitor(true, p.outputDeviceId);
    }
  }

  function toggleTest() {
    const on = !testing;
    setTesting(on);
    micEngine.setMonitor(on, s.outputDeviceId);
  }

  const inputs = devices.filter((d) => d.kind === 'audioinput');
  const outputs = devices.filter((d) => d.kind === 'audiooutput');

  return (
    <div className="settings">
      {micErr && <p className="error">Microfono non disponibile: {micErr}</p>}

      <div className="two-cols">
        <label className="field">
          <span>Microfono</span>
          <select value={s.inputDeviceId} onChange={(e) => update({ inputDeviceId: e.target.value })}>
            <option value="default">Predefinito di sistema</option>
            {inputs
              .filter((d) => d.deviceId && d.deviceId !== 'default')
              .map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || 'Microfono'}
                </option>
              ))}
          </select>
        </label>
        <label className="field">
          <span>Uscita audio</span>
          <select
            value={s.outputDeviceId}
            disabled={!canPickOutput}
            onChange={(e) => update({ outputDeviceId: e.target.value })}
            title={canPickOutput ? '' : 'Questo browser non permette di scegliere l’uscita'}
          >
            <option value="default">Predefinita di sistema</option>
            {outputs
              .filter((d) => d.deviceId && d.deviceId !== 'default')
              .map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || 'Uscita'}
                </option>
              ))}
          </select>
        </label>
      </div>

      <h3>Attivazione a voce</h3>
      <p className="dim small">
        Il microfono si apre solo quando parli: la barra diventa verde quando gli altri ti sentono. Sposta la soglia
        appena sopra il rumore di fondo (tastiera, ventole).
      </p>
      <LevelMeter thresholdDb={s.thresholdDb} onThreshold={(v) => update({ thresholdDb: v })} />
      <div className="row">
        <button className={testing ? 'primary' : ''} onClick={toggleTest}>
          {testing ? 'Ferma il test' : 'Test del microfono'}
        </button>
        <span className="dim small">
          {testing ? 'Ti senti come ti sentono gli altri (meglio con le cuffie).' : 'Riascolta la tua voce già filtrata.'}
        </span>
      </div>
      <label className="field">
        <span>Tieni aperto dopo la voce: {s.holdMs} ms</span>
        <input type="range" min={100} max={1000} step={50} value={s.holdMs} onChange={(e) => update({ holdMs: Number(e.target.value) })} />
      </label>
      <label className="field">
        <span>Volume del microfono: {Math.round(s.inputGain * 100)}%</span>
        <input type="range" min={0} max={2} step={0.05} value={s.inputGain} onChange={(e) => update({ inputGain: Number(e.target.value) })} />
      </label>

      <h3>Filtri</h3>
      <Toggle
        label="Soppressione del rumore (RNNoise)"
        hint="Toglie ventole, tastiera e rumori di fondo. Aiuta anche l'attivazione a voce a riconoscere la voce."
        checked={s.rnnoise}
        onChange={(v) => update({ rnnoise: v })}
      />
      <Toggle
        label="Cancellazione dell'eco"
        hint="Necessaria se usi le casse invece delle cuffie."
        checked={s.echoCancellation}
        onChange={(v) => update({ echoCancellation: v })}
      />
      <Toggle
        label="Controllo automatico del guadagno"
        hint="Il browser regola da solo il volume del microfono."
        checked={s.autoGainControl}
        onChange={(v) => update({ autoGainControl: v })}
      />
      <Toggle
        label="Filtro passa-alto (80 Hz)"
        hint="Taglia rimbombi, colpi sulla scrivania e ronzii bassi."
        checked={s.highpass}
        onChange={(v) => update({ highpass: v })}
      />
      <Toggle
        label="Compressore leggero"
        hint="Rende più uniforme il volume della voce."
        checked={s.compressor}
        onChange={(v) => update({ compressor: v })}
      />
      <Toggle
        label="Soppressione del rumore del browser"
        hint="Alternativa più leggera a RNNoise; di solito meglio lasciarla spenta se RNNoise è acceso."
        checked={s.nativeNoiseSuppression}
        onChange={(v) => update({ nativeNoiseSuppression: v })}
      />
    </div>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="switch" aria-hidden />
      <span>
        <span>{label}</span>
        <span className="dim small block">{hint}</span>
      </span>
    </label>
  );
}

const MIN_DB = -80;
const MAX_DB = -10;
const pct = (db: number) => ((Math.max(MIN_DB, Math.min(MAX_DB, db)) - MIN_DB) / (MAX_DB - MIN_DB)) * 100;

function LevelMeter({ thresholdDb, onThreshold }: { thresholdDb: number; onThreshold: (db: number) => void }) {
  const barRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [floor, setFloor] = useState(-70);

  useEffect(() => {
    let level = MIN_DB;
    let n = 0;
    return micEngine.onLevel((r) => {
      // salita immediata, discesa morbida
      level = r.db > level ? r.db : level * 0.85 + r.db * 0.15;
      if (barRef.current) barRef.current.style.width = `${pct(level)}%`;
      setOpen(r.open);
      if (++n % 10 === 0) setFloor(Math.round(r.floor ?? -70));
    });
  }, []);

  return (
    <div className="meter-wrap">
      <div className={`meter ${open ? 'open' : ''}`}>
        <div className="meter-bar" ref={barRef} />
        <div className="meter-threshold" style={{ left: `${pct(thresholdDb)}%` }} />
        <div className="meter-floor" title="Rumore della stanza + 10 dB: sotto non si apre mai" style={{ left: `${pct(floor + 10)}%` }} />
      </div>
      <input
        className="meter-slider"
        type="range"
        min={MIN_DB}
        max={MAX_DB}
        step={1}
        value={thresholdDb}
        onChange={(e) => onThreshold(Number(e.target.value))}
        aria-label="Soglia di attivazione"
      />
      <div className="row small dim">
        <span>
          Soglia: {thresholdDb} dB · rumore della stanza: {floor} dB (si apre sopra {Math.max(thresholdDb, floor + 10)} dB)
        </span>
        <span className={open ? 'ok' : ''}>{open ? '● trasmetti' : '○ silenzio'}</span>
      </div>
    </div>
  );
}

function SoundSettings() {
  const s = useSettings((x) => x.settings);
  const patch = useSettings((x) => x.patch);
  const me = useApp((x) => x.me)!;
  const sounds = useApp((x) => x.sounds);
  const users = useApp((x) => x.users);
  const mine = users.find((u) => u.id === me.id);
  const isAdmin = me.perms.muteOthers; // può spegnere i suoni degli altri
  const short = sounds.filter((x) => x.durationMs <= LIMITS.entryMaxMs + 60);
  const [err, setErr] = useState<string | null>(null);

  function toggleIn(list: string[], id: string) {
    return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  }

  function pickSound(kind: 'entrySoundId' | 'exitSoundId', id: string) {
    setErr(null);
    void api.setMySounds({ [kind]: id || null }).catch((e: ApiError) => setErr(e.userMessage ?? 'Non riuscito'));
  }

  function SoundSelect({ kind, value }: { kind: 'entrySoundId' | 'exitSoundId'; value: string | null }) {
    const cur = sounds.find((x) => x.id === value);
    return (
      <div className="row">
        <select value={value ?? ''} onChange={(e) => pickSound(kind, e.target.value)}>
          <option value="">Nessuno</option>
          {short.map((x) => (
            <option key={x.id} value={x.id}>
              {x.emoji ?? '🔊'} {x.name} ({(x.durationMs / 1000).toFixed(1)} s)
            </option>
          ))}
        </select>
        <button disabled={!cur} onClick={() => cur && void playFile(cur.file, s.soundboardVolume)}>
          Ascolta
        </button>
      </div>
    );
  }

  return (
    <div className="settings">
      <h3>I miei suoni</h3>
      {me.perms.entrySound ? (
        <>
          <p className="dim small">Partono per tutti quando entri o esci da un canale. Vanno bene i suoni fino a {LIMITS.entryMaxMs / 1000} secondi.</p>
          <label className="field">
            <span>Quando entro</span>
            <SoundSelect kind="entrySoundId" value={mine?.entrySoundId ?? null} />
          </label>
          <label className="field">
            <span>Quando esco</span>
            <SoundSelect kind="exitSoundId" value={mine?.exitSoundId ?? null} />
          </label>
        </>
      ) : (
        <p className="dim small">Il tuo gruppo non può avere un suono d'ingresso.</p>
      )}
      {err && <p className="error">{err}</p>}

      <h3>Cosa sento io</h3>
      <label className="field">
        <span>Volume di soundboard e suoni d'ingresso: {Math.round(Math.max(s.soundboardVolume, isAdmin ? 0 : MIN_SOUND_VOLUME) * 100)}%</span>
        <input
          type="range"
          min={isAdmin ? 0 : MIN_SOUND_VOLUME}
          max={1.5}
          step={0.05}
          value={Math.max(s.soundboardVolume, isAdmin ? 0 : MIN_SOUND_VOLUME)}
          onChange={(e) => patch({ soundboardVolume: Number(e.target.value) })}
        />
      </label>
      {!isAdmin && (
        <p className="dim small">I suoni restano sempre accesi per tutti: puoi solo abbassarli (fino al 20%).</p>
      )}
      {isAdmin && (
        <>
      <Toggle label="Soundboard" hint="Senti i suoni che gli altri fanno partire." checked={s.soundboardEnabled} onChange={(v) => patch({ soundboardEnabled: v })} />
      <Toggle label="Suoni d'ingresso e d'uscita" hint="Senti il suono scelto da chi entra o esce." checked={s.entrySoundsEnabled} onChange={(v) => patch({ entrySoundsEnabled: v })} />

      <h3>Per persona (solo admin)</h3>
      <div className="people">
        {users
          .filter((u) => u.id !== me.id)
          .map((u) => (
            <div key={u.id} className="person row">
              <Name userId={u.id} fallback={u.displayName} />
              <label className="mini-check">
                <input type="checkbox" checked={!s.mutedEntryUsers.includes(u.id)} onChange={() => patch({ mutedEntryUsers: toggleIn(s.mutedEntryUsers, u.id) })} />
                ingresso/uscita
              </label>
              <label className="mini-check">
                <input type="checkbox" checked={!s.mutedSoundboardUsers.includes(u.id)} onChange={() => patch({ mutedSoundboardUsers: toggleIn(s.mutedSoundboardUsers, u.id) })} />
                soundboard
              </label>
            </div>
          ))}
        {users.length <= 1 && <p className="dim small">Ancora nessun altro.</p>}
      </div>
        </>
      )}
    </div>
  );
}

function WebAppSettings() {
  const { canInstall, install } = useInstallPrompt();
  const installed = isInstalledApp();
  return (
    <div className="settings">
      <h3>Brusio come app</h3>
      {installed ? (
        <p>✅ Stai usando Brusio come app installata. Si aggiorna da sola.</p>
      ) : (
        <>
          <p className="dim small">
            Da Edge o Chrome puoi installare Brusio come app: finestra sua, icona nella barra delle applicazioni e nel menu Start,
            aggiornamenti sempre automatici. Consigliata: Windows non la blocca mai.
          </p>
          {canInstall ? (
            <button className="primary" onClick={() => void install()}>
              Installa Brusio
            </button>
          ) : (
            <p className="small">
              Se il pulsante non compare: menu del browser (⋯) → <strong>App</strong> → <strong>Installa Brusio</strong>.
            </p>
          )}
        </>
      )}
      <h3>Sul Mac</h3>
      <p className="dim small">
        Con <strong>Chrome</strong> o <strong>Edge</strong>: menu ⋮ → <strong>Trasmetti, salva e condividi</strong> (Edge:{' '}
        <strong>App</strong>) → <strong>Installa Brusio</strong>. Con <strong>Safari</strong>: menu File →{' '}
        <strong>Aggiungi al Dock</strong>. Con Chrome/Edge funziona anche la condivisione schermo.
      </p>
      <h3>Sul telefono Android</h3>
      <p className="dim small">
        Apri Brusio con <strong>Chrome</strong> → menu <strong>⋮</strong> → <strong>Installa app</strong> (o «Aggiungi a
        schermata Home»). La voce resta attiva anche mentre giochi: Chrome mostra la notifica «sta usando il microfono».
        Se si interrompe, in Impostazioni → App → Chrome → Batteria scegli <strong>Senza restrizioni</strong>.
      </p>
      <h3>Avvio con Windows</h3>
      <p className="dim small">
        Con Edge: apri <code>edge://apps</code>, clic destro su Brusio → <strong>Avvia automaticamente all'accesso</strong>. Con
        Chrome: tasto destro sull'icona di Brusio nel menu Start → <strong>Altro</strong> → <strong>Apri percorso file</strong> e
        copia il collegamento in <code>shell:startup</code>.
      </p>
      <h3>App per Windows (in prova)</h3>
      <p className="dim small">
        C'è anche un'app classica con l'icona vicino all'orologio, ma finché non è firmata Windows può bloccarla («Smart App
        Control»). Se si apre sul tuo PC va bene usarla.
      </p>
      <a className="button" href="/download/windows">
        Scarica l'app classica
      </a>
    </div>
  );
}

function AppSettings() {
  const [info, setInfo] = useState<DesktopInfo | null>(null);
  const [status, setStatus] = useState('');
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!isDesktop()) return;
    void desktop.info().then((i) => {
      setInfo(i);
      setStatus(i.updateStatus);
    });
    let off: (() => void) | undefined;
    void desktop.onUpdateStatus(setStatus).then((f) => (off = f));
    return () => off?.();
  }, []);

  if (!isDesktop()) return <WebAppSettings />;

  return (
    <div className="settings">
      <h3>App per Windows</h3>
      <p>
        Versione <strong>{info?.version ?? '…'}</strong>
      </p>
      <Toggle
        label="Avvia con Windows"
        hint="Parte nascosta, con l'icona vicino all'orologio."
        checked={!!info?.autostart}
        onChange={(v) =>
          void desktop
            .setAutostart(v)
            .then((on) => setInfo((i) => (i ? { ...i, autostart: on } : i)))
            .catch((e: unknown) => setErr(String(e)))
        }
      />
      <h3>Aggiornamenti</h3>
      <p className="dim small">
        Automatici: all'avvio e ogni 4 ore. Se sei in un canale, l'installazione aspetta che tu esca. L'interfaccia invece si
        aggiorna da sola a ogni avvio.
      </p>
      <div className="row">
        <span className="small">{status || '—'}</span>
        <button onClick={() => void desktop.checkUpdates().catch((e: unknown) => setErr(String(e)))}>Controlla ora</button>
      </div>
      <p className="dim small">Chiudendo la finestra Brusio resta nel tray; per uscire: clic destro sull'icona → Esci.</p>
      {err && <p className="error">{err}</p>}
    </div>
  );
}

