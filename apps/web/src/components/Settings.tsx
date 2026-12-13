import { useEffect, useRef, useState } from 'react';
import { LogOut, X } from 'lucide-react';
import { micEngine } from '../audio/engine';
import { LIMITS } from '@brusio/shared';
import { api, ApiError } from '../lib/api';
import { playFile, MIN_SOUND_VOLUME } from '../lib/sounds';
import { desktop, isDesktop, type DesktopInfo } from '../lib/desktop';
import { isInstalledApp, useInstallPrompt } from '../lib/pwa';
import { AccountSettings, ProfileSettings } from './AccountSettings';
import { ChannelsSettings, InvitesSettings, MembersSettings, More, RolesSettings, ServerOverview, Switch } from './AdminPanel';
import { SoundsAdmin } from './Soundboard';
import { CHIMES, chime } from '../lib/chimes';
import { useApp, useSettings, type Settings } from '../lib/store';
import { canPickOutput } from '../lib/output';
import { leave } from '../lib/voice';

const HOLDER = 'settings';

type Section = 'account' | 'profile' | 'audio' | 'sounds' | 'keys' | 'app' | 'server' | 'roles' | 'channels' | 'members' | 'invites' | 'soundadmin';

/** Impostazioni a schermo intero, con le sezioni a sinistra (come su Discord). */
export function SettingsModal() {
  const set = useApp((s) => s.set);
  const me = useApp((s) => s.me)!;
  const group = useApp((s) => s.group);
  const initial = useApp((s) => s.settingsSection);
  const start = initial?.startsWith('channel:') ? 'channels' : ((initial as Section | undefined) ?? 'account');
  const [sec, setSec] = useState<Section>(start);
  const [navOpen, setNavOpen] = useState(false);
  const p = me.perms;
  const close = () => set({ settingsOpen: false, settingsSection: undefined });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const server: [Section, string, boolean][] = [
    ['server', 'Panoramica', p.server],
    ['roles', 'Ruoli', p.roles],
    ['channels', 'Canali', p.channels],
    ['members', 'Membri', p.users],
    ['invites', 'Inviti', p.invites],
    ['soundadmin', 'Soundboard', p.deleteAny || p.upload],
  ];
  const item = (k: Section, label: string) => (
    <button key={k} className={sec === k ? 'active' : ''} onClick={() => (setSec(k), setNavOpen(false))}>
      {label}
    </button>
  );
  const visibleServer = server.filter(([, , ok]) => ok);
  return (
    <div className="settings-screen" role="dialog" aria-label="Impostazioni">
      <nav className={`ss-nav ${navOpen ? 'open' : ''}`}>
        <div className="ss-nav-inner">
          <h6>Impostazioni utente</h6>
          {item('account', 'Il mio account')}
          {item('profile', 'Profilo')}
          <h6>Impostazioni dell'app</h6>
          {item('audio', 'Voce e video')}
          {item('sounds', 'Suoni e notifiche')}
          {item('keys', 'Scorciatoie')}
          {item('app', 'App e installazione')}
          {visibleServer.length > 0 && (
            <>
              <h6>{group.name ?? 'Gruppo'}</h6>
              {visibleServer.map(([k, l]) => item(k, l))}
            </>
          )}
          <div className="ss-sep" />
          <button
            className="danger-text"
            onClick={async () => {
              await leave();
              await api.logout().catch(() => {});
              set({ me: null, settingsOpen: false });
            }}
          >
            Esci <LogOut size={14} />
          </button>
        </div>
      </nav>
      <main className="ss-main">
        <button className="ss-menu only-mobile" onClick={() => setNavOpen((o) => !o)}>
          ☰ Sezioni
        </button>
        <div className="ss-content">
          {sec === 'account' ? (
            <AccountSettings />
          ) : sec === 'profile' ? (
            <ProfileSettings />
          ) : sec === 'audio' ? (
            <AudioSettings />
          ) : sec === 'sounds' ? (
            <SoundSettings />
          ) : sec === 'keys' ? (
            <KeySettings />
          ) : sec === 'app' ? (
            <AppSettings />
          ) : sec === 'server' ? (
            <ServerOverview />
          ) : sec === 'roles' ? (
            <RolesSettings />
          ) : sec === 'channels' ? (
            <ChannelsSettings initial={initial?.startsWith('channel:') ? initial.slice(8) : undefined} />
          ) : sec === 'members' ? (
            <MembersSettings />
          ) : sec === 'invites' ? (
            <InvitesSettings />
          ) : (
            <SoundsAdmin />
          )}
        </div>
        <button className="ss-close" onClick={close} title="Chiudi (Esc)">
          <X size={18} />
          <span>ESC</span>
        </button>
      </main>
    </div>
  );
}

function KeySettings() {
  return (
    <div className="settings">
      <h2>Scorciatoie</h2>
      <ul className="keys">
        <li>
          <span className="grow">Silenzia / riattiva il microfono</span>
          <kbd>Ctrl</kbd> <kbd>Maiusc</kbd> <kbd>M</kbd>
        </li>
        <li>
          <span className="grow">Disattiva / riattiva l'audio</span>
          <kbd>Ctrl</kbd> <kbd>Maiusc</kbd> <kbd>D</kbd>
        </li>
        <li>
          <span className="grow">Apri la soundboard</span>
          <kbd>Ctrl</kbd> <kbd>Maiusc</kbd> <kbd>S</kbd>
        </li>
        <li>
          <span className="grow">Chiudi menu e finestre</span>
          <kbd>Esc</kbd>
        </li>
      </ul>
      <p className="dim small">Sul Mac al posto di Ctrl si usa ⌘. Funzionano quando la finestra di Brusio è in primo piano.</p>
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

/** profili del microfono, come «Isolamento voce» / «Studio» di Discord */
const PROFILES: Record<'voce' | 'studio', Partial<Settings>> = {
  voce: { rnnoise: true, echoCancellation: true, autoGainControl: false, autoVoiceGain: true, highpass: true, compressor: true, nativeNoiseSuppression: false },
  studio: { rnnoise: false, echoCancellation: false, autoGainControl: false, autoVoiceGain: false, highpass: false, compressor: false, nativeNoiseSuppression: false },
};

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

  function update(p: Partial<Settings>, custom = true) {
    const filterKeys = ['rnnoise', 'echoCancellation', 'autoGainControl', 'autoVoiceGain', 'highpass', 'compressor', 'nativeNoiseSuppression'];
    if (custom && Object.keys(p).some((k) => filterKeys.includes(k))) p = { ...p, inputProfile: 'custom' };
    patch(p);
    const next = { ...useSettings.getState().settings };
    void micEngine.update(next).catch((e: Error) => setMicErr(e.message));
    if (p.outputDeviceId !== undefined && testing) micEngine.setMonitor(true, p.outputDeviceId);
  }

  function toggleTest() {
    const on = !testing;
    setTesting(on);
    micEngine.setMonitor(on, canPickOutput ? s.outputDeviceId : undefined);
  }

  const inputs = devices.filter((d) => d.kind === 'audioinput');
  const outputs = devices.filter((d) => d.kind === 'audiooutput');

  return (
    <div className="settings">
      <h2>Voce e video</h2>
      {micErr && <p className="error">Microfono non disponibile: {micErr}</p>}

      <div className="two-cols">
        <label className="field">
          <span>Microfono</span>
          <select value={s.inputDeviceId} onChange={(e) => update({ inputDeviceId: e.target.value }, false)}>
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
            value={canPickOutput ? s.outputDeviceId : 'default'}
            disabled={!canPickOutput}
            onChange={(e) => update({ outputDeviceId: e.target.value }, false)}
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
            {canPickOutput && s.outputDeviceId !== 'default' && outputs.some((d) => d.deviceId) && !outputs.some((d) => d.deviceId === s.outputDeviceId) && (
              <option value={s.outputDeviceId}>Uscita scelta (ora scollegata)</option>
            )}
          </select>
          {!canPickOutput && <span className="dim small">Safari usa sempre l’uscita del sistema: cambiala da lì, oppure usa Chrome o Edge.</span>}
        </label>
      </div>

      <h3>Test del microfono</h3>
      <LevelMeter thresholdDb={s.thresholdDb} onThreshold={(v) => update({ thresholdDb: v }, false)} />
      <div className="row">
        <button className={testing ? 'primary' : ''} onClick={toggleTest}>
          {testing ? 'Ferma il test' : 'Facciamo un test'}
        </button>
        <span className="dim small">{testing ? 'Ti senti come ti sentono gli altri.' : 'Riascolta la tua voce già filtrata (meglio con le cuffie).'}</span>
      </div>
      <More label="Come funziona l'attivazione a voce">
        Il microfono si apre solo quando parli e la barra diventa verde. Il segno arancione è la soglia: spostala appena sopra il rumore di fondo. Sotto il
        segno grigio (rumore della stanza + 10 dB) non si apre mai, così tastiera e ventole restano fuori.
      </More>

      <h3>Profilo del microfono</h3>
      <div className="profiles">
        {(
          [
            ['voce', 'Isolamento voce', 'Solo la tua voce: rumori tolti, volume regolato da solo.'],
            ['studio', 'Studio', 'Il suono puro del microfono, senza filtri. Per microfoni buoni.'],
            ['custom', 'Personalizzato', 'Scegli tu i filtri qui sotto.'],
          ] as const
        ).map(([k, label, hint]) => (
          <button
            key={k}
            className={`profile-card-btn ${s.inputProfile === k ? 'on' : ''}`}
            onClick={() => (k === 'custom' ? patch({ inputProfile: 'custom' }) : update({ ...PROFILES[k], inputProfile: k }, false))}
          >
            <span className="radio" />
            <span>
              <strong>{label}</strong>
              <span className="dim small block">{hint}</span>
            </span>
          </button>
        ))}
      </div>

      <h3>Volume del microfono</h3>
      <Switch
        label="Guadagno automatico sulla voce"
        hint="Brusio ascolta la tua voce e regola da solo il volume: piano o lontano dal microfono ti sentono uguale, e se urli non distorce. Il volume cambia piano, solo mentre parli."
        checked={s.autoVoiceGain !== false}
        onChange={(v) => update({ autoVoiceGain: v })}
      />
      <label className="field">
        <span>Volume di partenza: {Math.round(s.inputGain * 100)}%</span>
        <input type="range" min={0} max={2} step={0.05} value={s.inputGain} onChange={(e) => update({ inputGain: Number(e.target.value) }, false)} />
      </label>
      <label className="field">
        <span>Tieni aperto dopo la voce: {s.holdMs} ms</span>
        <input type="range" min={100} max={1000} step={50} value={s.holdMs} onChange={(e) => update({ holdMs: Number(e.target.value) }, false)} />
      </label>

      <details className="more block-more" open={s.inputProfile === 'custom'}>
        <summary>Filtri avanzati</summary>
        <div className="more-body">
          <Switch label="Soppressione del rumore (RNNoise)" hint="Toglie ventole, tastiera e rumori di fondo; aiuta anche a riconoscere la voce." checked={s.rnnoise} onChange={(v) => update({ rnnoise: v })} />
          <Switch label="Cancellazione dell'eco" hint="Necessaria se usi le casse invece delle cuffie." checked={s.echoCancellation} onChange={(v) => update({ echoCancellation: v })} />
          <Switch label="Filtro passa-alto (80 Hz)" hint="Taglia rimbombi, colpi sulla scrivania e ronzii." checked={s.highpass} onChange={(v) => update({ highpass: v })} />
          <Switch label="Compressore leggero" hint="Rende più uniforme il volume della voce." checked={s.compressor} onChange={(v) => update({ compressor: v })} />
          <Switch label="Guadagno automatico del browser" hint="Quello del sistema: di solito meglio spento se è acceso quello di Brusio." checked={s.autoGainControl} onChange={(v) => update({ autoGainControl: v })} />
          <Switch label="Soppressione del rumore del browser" hint="Più leggera di RNNoise; meglio spenta se RNNoise è acceso." checked={s.nativeNoiseSuppression} onChange={(v) => update({ nativeNoiseSuppression: v })} />
        </div>
      </details>

      <h3>Altro</h3>
      <Switch label="Chiedi prima di cambiare canale" hint="Se sei già in voce, chiede conferma prima di passare a un altro canale." checked={s.confirmSwitch} onChange={(v) => patch({ confirmSwitch: v })} />
      <label className="field">
        <span>Volume dell'audio degli stream: {Math.round(s.streamVolume * 100)}%</span>
        <input type="range" min={0} max={1.5} step={0.05} value={s.streamVolume} onChange={(e) => patch({ streamVolume: Number(e.target.value) })} />
      </label>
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
  const [agc, setAgc] = useState(0);

  useEffect(() => {
    let level = MIN_DB;
    let n = 0;
    return micEngine.onLevel((r) => {
      // salita immediata, discesa morbida
      level = r.db > level ? r.db : level * 0.85 + r.db * 0.15;
      if (barRef.current) barRef.current.style.width = `${pct(level)}%`;
      setOpen(r.open);
      if (++n % 10 === 0) {
        setFloor(Math.round(r.floor ?? -70));
        setAgc(r.agc ?? 0);
      }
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
          Soglia {thresholdDb} dB · stanza {floor} dB{agc ? ` · guadagno ${agc > 0 ? '+' : ''}${agc} dB` : ''}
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
  const canMute = me.perms.muteOthers; // può spegnere i suoni degli altri
  const short = sounds.filter((x) => x.durationMs <= LIMITS.entryMaxMs + 60);
  const [err, setErr] = useState<string | null>(null);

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
        <button disabled={!cur} onClick={() => cur && void playFile(cur.file, s.soundboardVolume, cur.volume)}>
          Ascolta
        </button>
      </div>
    );
  }
  const vmin = canMute ? 0 : MIN_SOUND_VOLUME;

  return (
    <div className="settings">
      <h2>Suoni e notifiche</h2>
      <h3>Il mio suono d'ingresso</h3>
      {me.perms.entrySound ? (
        <>
          <p className="dim small">Parte per tutti quando entri o esci (suoni fino a {LIMITS.entryMaxMs / 1000} s). Col tasto destro su un canale puoi entrare senza.</p>
          <div className="two-cols">
            <label className="field">
              <span>Quando entro</span>
              <SoundSelect kind="entrySoundId" value={mine?.entrySoundId ?? null} />
            </label>
            <label className="field">
              <span>Quando esco</span>
              <SoundSelect kind="exitSoundId" value={mine?.exitSoundId ?? null} />
            </label>
          </div>
        </>
      ) : (
        <p className="dim small">Il tuo ruolo non può avere un suono d'ingresso.</p>
      )}
      {err && <p className="error">{err}</p>}

      <h3>Soundboard</h3>
      <label className="field">
        <span>Volume della soundboard e degli ingressi: {Math.round(Math.max(s.soundboardVolume, vmin) * 100)}%</span>
        <input type="range" min={vmin} max={1.5} step={0.05} value={Math.max(s.soundboardVolume, vmin)} onChange={(e) => patch({ soundboardVolume: Number(e.target.value) })} />
      </label>
      {canMute ? (
        <>
          <Switch label="Senti la soundboard" checked={s.soundboardEnabled} onChange={(v) => patch({ soundboardEnabled: v })} />
          <Switch label="Senti i suoni d'ingresso e d'uscita" checked={s.entrySoundsEnabled} onChange={(v) => patch({ entrySoundsEnabled: v })} />
          <p className="dim small">Per spegnerli a una sola persona: tasto destro sul suo nome.</p>
        </>
      ) : (
        <p className="dim small">I suoni restano accesi per tutti: puoi solo abbassarli (fino al 20%).</p>
      )}

      <h3>Suoni di notifica</h3>
      <label className="field">
        <span>Volume delle notifiche: {Math.round(s.chimeVolume * 100)}%</span>
        <input type="range" min={0} max={1} step={0.05} value={s.chimeVolume} onChange={(e) => patch({ chimeVolume: Number(e.target.value) })} onMouseUp={() => chime('join', true)} />
      </label>
      <details className="more block-more">
        <summary>Scegli quali notifiche sentire ({CHIMES.filter((c) => s.chimes[c.kind] !== false).length}/{CHIMES.length})</summary>
        <div className="more-body">
          {CHIMES.map((c) => (
            <div key={c.kind} className="chime-row">
              <button className="icon" title="Ascolta" onClick={() => chime(c.kind, true)}>
                ▶
              </button>
              <Switch label={c.label} checked={s.chimes[c.kind] !== false} onChange={(v) => patch({ chimes: { ...s.chimes, [c.kind]: v } })} />
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}

function WebAppSettings() {
  const { canInstall, install } = useInstallPrompt();
  const installed = isInstalledApp();
  return (
    <div className="settings">
      <h2>App e installazione</h2>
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
      <details className="more block-more">
        <summary>Sul Mac</summary>
        <p className="dim small more-body">
        Con <strong>Chrome</strong> o <strong>Edge</strong>: menu ⋮ → <strong>Trasmetti, salva e condividi</strong> (Edge:{' '}
        <strong>App</strong>) → <strong>Installa Brusio</strong>. Con <strong>Safari</strong>: menu File →{' '}
        <strong>Aggiungi al Dock</strong>. Con Chrome/Edge funziona anche la condivisione schermo.
      </p>
      </details>
      <details className="more block-more">
        <summary>Sul telefono Android</summary>
        <p className="dim small more-body">
        Apri Brusio con <strong>Chrome</strong> → menu <strong>⋮</strong> → <strong>Installa app</strong> (o «Aggiungi a
        schermata Home»). La voce resta attiva anche mentre giochi: Chrome mostra la notifica «sta usando il microfono».
        Se si interrompe, in Impostazioni → App → Chrome → Batteria scegli <strong>Senza restrizioni</strong>.
      </p>
      </details>
      <details className="more block-more">
        <summary>Avvio con Windows</summary>
        <p className="dim small more-body">
        Con Edge: apri <code>edge://apps</code>, clic destro su Brusio → <strong>Avvia automaticamente all'accesso</strong>. Con
        Chrome: tasto destro sull'icona di Brusio nel menu Start → <strong>Altro</strong> → <strong>Apri percorso file</strong> e
        copia il collegamento in <code>shell:startup</code>.
      </p>
      </details>
      <details className="more block-more">
        <summary>App per Windows (in prova)</summary>
        <p className="dim small more-body">
        C'è anche un'app classica con l'icona vicino all'orologio, ma finché non è firmata Windows può bloccarla («Smart App
        Control»). Se si apre sul tuo PC va bene usarla.
      </p>
      </details>
      <a className="button" href="/download/windows">
        Scarica l'app classica (in prova)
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

