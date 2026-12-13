import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Pencil, Play, Plus, Search, Trash2, Volume1, X } from 'lucide-react';
import { LIMITS, SOUND_VOLUME, type Sound } from '@brusio/shared';
import { api, ApiError } from '../lib/api';
import { MIN_SOUND_VOLUME, playFile, soundVolume } from '../lib/sounds';
import { EmojiPicker } from './EmojiPicker';
import { Trimmer, type Range } from './Trimmer';
import { cut, openSound, toWav } from '../lib/trim';
import { useApp, useSettings } from '../lib/store';

/** icona dei preferiti: falce e martello (al posto della stellina) */
export const FavIcon = ({ on = true, size = 16 }: { on?: boolean; size?: number }) => (
  <img src="/preferiti.png" alt="" width={size} height={size} className={`fav-icon ${on ? 'on' : ''}`} draggable={false} />
);

/** Soundboard a comparsa (come su Discord): preferiti in alto, poi tutti; ▶ per ascoltare solo tu. */
export function Soundboard() {
  const open = useApp((s) => s.soundboardOpen);
  const set = useApp((s) => s.set);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (ref.current?.contains(t) || t.closest('.vp-buttons') || t.closest('.modal-backdrop')) return;
      set({ soundboardOpen: false });
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.modal-backdrop') && set({ soundboardOpen: false });
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', key);
    };
  }, [open, set]);
  if (!open) return null;
  return (
    <div ref={ref} className="sb-pop" role="dialog" aria-label="Soundboard">
      <SoundboardBody />
    </div>
  );
}

function SoundboardBody() {
  const sounds = useApp((s) => s.sounds);
  const channelId = useApp((s) => s.channelId);
  const channel = useApp((s) => s.channels.find((c) => c.id === s.channelId));
  const connected = useApp((s) => s.conn === 'connected');
  const me = useApp((s) => s.me)!;
  const last = useApp((s) => s.lastSound);
  const vol = useSettings((s) => s.settings.soundboardVolume);
  const favs = useSettings((s) => s.settings.favoriteSounds);
  const patch = useSettings((s) => s.patch);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [, tick] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [edit, setEdit] = useState<Sound | null>(null);
  const [q, setQ] = useState('');
  const minVol = me.perms.muteOthers ? 0 : MIN_SOUND_VOLUME;
  const canPlay = !!channel?.perms.play;

  const cooling = cooldownUntil > Date.now();
  useEffect(() => {
    if (!cooling) return;
    const t = setTimeout(() => tick((x) => x + 1), cooldownUntil - Date.now() + 20);
    return () => clearTimeout(t);
  }, [cooldownUntil, cooling]);

  // il suono che sta suonando adesso (illuminato nella griglia)
  const playing = last?.soundId && Date.now() - last.at < (sounds.find((x) => x.id === last.soundId)?.durationMs ?? 0) ? last.soundId : null;
  useEffect(() => {
    if (!playing) return;
    const ms = (sounds.find((x) => x.id === playing)?.durationMs ?? 0) - (Date.now() - (last?.at ?? 0));
    const t = setTimeout(() => tick((x) => x + 1), Math.max(ms, 0) + 30);
    return () => clearTimeout(t);
  }, [playing, last, sounds]);

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return [...sounds]
      .filter((s) => !needle || s.name.toLowerCase().includes(needle) || (s.ownerName ?? '').toLowerCase().includes(needle))
      .sort((a, b) => a.name.localeCompare(b.name, 'it', { sensitivity: 'base' }));
  }, [sounds, q]);
  const favList = list.filter((s) => favs.includes(s.id));

  async function play(s: Sound) {
    if (!channelId || cooling) return;
    setErr(null);
    try {
      const r = await api.play(channelId, s.id);
      setCooldownUntil(Date.now() + r.cooldownMs);
    } catch (e) {
      if (e instanceof ApiError && e.retryAfterMs) setCooldownUntil(Date.now() + e.retryAfterMs);
      else setErr(e instanceof ApiError ? (e.userMessage ?? 'Non riuscito') : 'Non riuscito');
    }
  }
  const toggleFav = (id: string) => patch({ favoriteSounds: favs.includes(id) ? favs.filter((x) => x !== id) : [...favs, id] });

  const grid = (items: Sound[]) => (
    <div className={`sb-grid ${cooling ? 'cooling' : ''}`}>
      {items.map((s) => {
        const isPlaying = playing === s.id;
        const fav = favs.includes(s.id);
        return (
          <div key={s.id} className={`sb-item ${isPlaying ? 'playing' : ''}`}>
            <button
              className="sb-btn"
              disabled={!connected || cooling || !canPlay}
              onClick={() => void play(s)}
              title={`${s.name} · caricato da ${s.ownerName} · ${(s.durationMs / 1000).toFixed(1)} s${isPlaying && last ? ` · fatto partire da ${last.by}` : ''}`}
            >
              <span className="sb-emoji">{s.emoji ?? '🔊'}</span>
              <span className="sb-name">{s.name}</span>
            </button>
            <div className="sb-tools">
              <button className="sb-tool" title="Ascolta solo tu" onClick={() => void playFile(s.file, soundVolume(), s.volume)}>
                <Play size={12} />
              </button>
              <button className={`sb-tool fav ${fav ? 'on' : ''}`} title={fav ? 'Togli dai preferiti' : 'Aggiungi ai preferiti'} onClick={() => toggleFav(s.id)}>
                <FavIcon on={fav} size={14} />
              </button>
              {me.perms.deleteAny && (
                <button className="sb-tool" title="Modifica il suono" onClick={() => setEdit(s)}>
                  <Pencil size={12} />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <>
      <header className="sb-head">
        <label className="sb-search">
          <Search size={14} className="dim" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca un suono…" aria-label="Cerca un suono" />
          {q && (
            <button className="icon" onClick={() => setQ('')} aria-label="Pulisci">
              <X size={12} />
            </button>
          )}
        </label>
        <div className="sb-vol" title="Volume dei suoni (solo per te)">
          <Volume1 size={16} className="dim" />
          <input type="range" min={minVol} max={1.5} step={0.05} value={Math.max(vol, minVol)} onChange={(e) => patch({ soundboardVolume: Number(e.target.value) })} />
          <span className="dim small sb-pct">{Math.round(Math.max(vol, minVol) * 100)}%</span>
        </div>
        {me.perms.upload && (
          <button className="icon" onClick={() => setUploadOpen(true)} title="Carica un suono">
            <Plus size={18} />
          </button>
        )}
      </header>
      <div className="sb-scroll">
        {err && <p className="error small">{err}</p>}
        {!canPlay && connected && <p className="dim small sb-hint">Qui puoi solo ascoltare i suoni.</p>}
        {!connected && <p className="dim small sb-hint">Entra in un canale per far partire i suoni. Con ▶ li ascolti solo tu.</p>}
        {favList.length > 0 && (
          <>
            <h5 className="sb-sec">
              <FavIcon size={14} /> Preferiti
            </h5>
            {grid(favList)}
          </>
        )}
        <h5 className="sb-sec">Tutti i suoni · {list.length}</h5>
        {sounds.length === 0 ? (
          <p className="dim small">Ancora nessun suono{me.perms.upload ? `: caricane uno (massimo ${LIMITS.boardMaxMs / 1000} s)` : ''}.</p>
        ) : list.length === 0 ? (
          <p className="dim small">Nessun suono con «{q}».</p>
        ) : (
          grid(list)
        )}
      </div>
      {cooling && <div className="sb-cooldown" style={{ animationDuration: `${cooldownUntil - Date.now()}ms` }} key={cooldownUntil} />}
      {uploadOpen && <SoundDialog onClose={() => setUploadOpen(false)} />}
      {edit && <SoundDialog sound={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

/** gestione dei suoni (impostazioni → Soundboard): rinomina, cambia emoji, elimina. Solo chi gestisce i suoni. */
export function SoundsAdmin() {
  const sounds = useApp((s) => s.sounds);
  const me = useApp((s) => s.me)!;
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<Sound | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const list = [...sounds]
    .filter((s) => !q.trim() || s.name.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name, 'it', { sensitivity: 'base' }));
  const fail = (e: unknown) => setErr(e instanceof ApiError ? (e.userMessage ?? 'Non riuscito') : 'Non riuscito');
  return (
    <div className="settings">
      <h2>Soundboard</h2>
      <p className="dim small">
        {sounds.length} suoni. Modificarli o eliminarli può solo chi ha il permesso «Gestire i suoni» (di solito admin e moderatori).
      </p>
      <div className="row">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca…" />
        {me.perms.upload && (
          <button className="primary" onClick={() => setUploadOpen(true)}>
            <Plus size={16} /> Carica
          </button>
        )}
      </div>
      {err && <p className="error small">{err}</p>}
      <ul className="list">
        {list.map((s) => (
          <li key={s.id}>
            <span className="sb-emoji small-emoji">{s.emoji ?? '🔊'}</span>
            <span className="grow">
              {s.name}
              <span className="dim small block">
                {s.ownerName} · {(s.durationMs / 1000).toFixed(1)} s
              </span>
            </span>
            <button className="icon" title="Ascolta" onClick={() => void playFile(s.file, soundVolume(), s.volume)}>
              <Play size={16} />
            </button>
            {me.perms.deleteAny && (
              <>
                <button className="icon" title="Modifica" onClick={() => setEdit(s)}>
                  <Pencil size={16} />
                </button>
                {confirmDel === s.id ? (
                  <>
                    <button className="danger" onClick={() => void api.deleteSound(s.id).catch(fail).finally(() => setConfirmDel(null))}>
                      Elimina
                    </button>
                    <button onClick={() => setConfirmDel(null)}>No</button>
                  </>
                ) : (
                  <button className="icon" title="Elimina" onClick={() => setConfirmDel(s.id)}>
                    <Trash2 size={16} />
                  </button>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      {uploadOpen && <SoundDialog onClose={() => setUploadOpen(false)} />}
      {edit && <SoundDialog sound={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

/** carica un suono nuovo oppure, con `sound`, modifica nome, emoji e taglio di uno esistente (o ne sostituisce il file) */
function SoundDialog({ sound, onClose }: { sound?: Sound; onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState(sound?.name ?? '');
  const [emoji, setEmoji] = useState(sound?.emoji ?? '');
  const [volume, setVolume] = useState(sound?.volume ?? 1);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<Sound | null>(null);
  /** audio aperto nel browser, da tagliare; null = il browser non sa leggerlo e si carica il file così com'è */
  const [buf, setBuf] = useState<AudioBuffer | null>(null);
  const [range, setRange] = useState<Range>({ start: 0, end: 0 });
  const [opening, setOpening] = useState(false);
  const picked = useRef(0);
  /** taglio di partenza del suono che si modifica: se non cambia, l'audio non si ritocca (ogni conversione perde un po') */
  const whole = useRef<Range | null>(null);
  const [replacing, setReplacing] = useState(false);

  useEffect(() => {
    if (!sound) return;
    const n = ++picked.current;
    setOpening(true);
    fetch(`/sounds/${sound.file}`)
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error())))
      .then((b) => openSound(new File([b], sound.file, { type: 'audio/ogg' })))
      .then((b) => {
        if (n !== picked.current) return;
        whole.current = { start: 0, end: Math.min(b.duration, LIMITS.boardMaxMs / 1000) };
        setBuf(b);
        setRange(whole.current);
      })
      .catch(() => n === picked.current && setErr('Non riesco ad aprire l’audio: puoi cambiare nome ed emoji o scegliere un file nuovo.'))
      .finally(() => n === picked.current && setOpening(false));
    return () => void picked.current++;
  }, [sound]);

  async function pick(f: File | undefined) {
    if (!f) return;
    const n = ++picked.current;
    setErr(null);
    setFile(null);
    setBuf(null);
    whole.current = null;
    setOpening(true);
    try {
      const b = await openSound(f);
      if (n !== picked.current) return;
      setBuf(b);
      setRange({ start: 0, end: Math.min(b.duration, LIMITS.boardMaxMs / 1000) });
    } catch (e) {
      if (n !== picked.current) return;
      // EncodingError = formato che il browser non legge: ci prova il server, se il file è piccolo
      if (!(e instanceof DOMException)) return setErr(e instanceof Error ? e.message : 'File non leggibile.');
      if (f.size > LIMITS.uploadMaxBytes) return setErr('Il browser non riesce ad aprire questo formato. Prova con un MP3, un WAV o un M4A.');
    } finally {
      if (n === picked.current) setOpening(false);
    }
    setFile(f);
    setName((old) => old || f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 32));
  }

  const audioChanged = !!file || (!!buf && !!whole.current && (range.start !== whole.current.start || range.end !== whole.current.end));

  async function save() {
    if (!sound && !file) return;
    setBusy(true);
    setErr(null);
    try {
      if (sound && !audioChanged) {
        await api.updateSound(sound.id, { name: name.trim(), emoji: emoji || null, volume });
        return onClose();
      }
      const piece = buf ? toWav(await cut(buf, range.start, range.end)) : file!;
      const saved = await api.uploadSound(piece, name.trim(), emoji.trim(), volume, sound?.id);
      if (sound) onClose();
      else setDone(saved);
    } catch (e) {
      setErr(e instanceof ApiError ? (e.userMessage ?? 'Non riuscito') : 'Non riuscito');
    } finally {
      setBusy(false);
    }
  }

  async function useAs(kind: 'entrySoundId' | 'exitSoundId') {
    if (!done) return;
    await api.setMySounds({ [kind]: done.id }).catch((e: ApiError) => setErr(e.userMessage ?? 'Non riuscito'));
    onClose();
  }

  // nel body: dentro la soundboard (che è trasformata e taglia i bordi) la finestra resterebbe chiusa nel pannello
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal small-modal" role="dialog" aria-label={sound ? 'Modifica il suono' : 'Carica un suono'}>
        <nav className="modal-tabs">
          <strong style={{ padding: '6px 10px' }}>{sound ? 'Modifica il suono' : 'Carica un suono'}</strong>
          <div className="spacer" />
          <button className="icon" onClick={onClose}>
            <X size={20} />
          </button>
        </nav>
        <div className="modal-body settings">
          {!done ? (
            <>
              <p className="dim small">
                {sound
                  ? `Caricato da ${sound.ownerName}. Le modifiche valgono per tutti.`
                  : `Scegli un file audio, anche una canzone intera, e taglia la parte che vuoi: fino a ${LIMITS.boardMaxMs / 1000} secondi.`}
              </p>
              {(!sound || replacing) && (
                <input type="file" accept="audio/*,video/*,.mp3,.ogg,.wav,.m4a,.opus,.webm,.flac" onChange={(e) => void pick(e.target.files?.[0])} />
              )}
              {opening && <p className="dim small">Apro il file…</p>}
              {(file || sound) && (
                <>
                  {buf ? (
                    <Trimmer buf={buf} value={range} gain={volume} onChange={setRange} />
                  ) : file && (
                    <p className="dim small">Questo formato non si può tagliare qui: verrà caricato intero, se dura al massimo {LIMITS.boardMaxMs / 1000} secondi.</p>
                  )}
                  <label className="field">
                    <span>Volume per tutti: {Math.round(volume * 100)}%</span>
                    <input
                      type="range"
                      min={SOUND_VOLUME.min}
                      max={SOUND_VOLUME.max}
                      step={0.05}
                      value={volume}
                      title="Doppio clic: torna al 100%"
                      onChange={(e) => setVolume(Number(e.target.value))}
                      onDoubleClick={() => setVolume(1)}
                    />
                  </label>
                  <label className="field">
                    <span>Nome</span>
                    <input value={name} onChange={(e) => setName(e.target.value)} maxLength={32} />
                  </label>
                  <div className="field">
                    <span>Emoji</span>
                    <EmojiPicker inline value={emoji} onChange={setEmoji} name={name} />
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              <p>
                {done.emoji ?? '🔊'} <strong>{done.name}</strong> caricato ({(done.durationMs / 1000).toFixed(1)} s).
              </p>
              <div className="row">
                <button onClick={() => void playFile(done.file, soundVolume(), done.volume)}>Ascolta</button>
                {done.durationMs <= LIMITS.entryMaxMs + 60 && (
                  <>
                    <button onClick={() => void useAs('entrySoundId')}>Usalo quando entro</button>
                    <button onClick={() => void useAs('exitSoundId')}>…quando esco</button>
                  </>
                )}
                <button className="primary" onClick={onClose}>
                  Fatto
                </button>
              </div>
            </>
          )}
          {done && err && <p className="error">{err}</p>}
        </div>
        {!done && err && <p className="error modal-err">{err}</p>}
        {!done && (file || sound) && (
            <div className="modal-foot">
              {sound && !replacing && <button className="left" onClick={() => setReplacing(true)}>Sostituisci il file…</button>}
              <button className="primary" disabled={busy || opening || !name.trim()} onClick={() => void save()}>
                {busy ? 'Salvo…' : sound ? 'Salva' : 'Carica'}
              </button>
            </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
