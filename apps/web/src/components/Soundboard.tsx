import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2, Volume1, X } from 'lucide-react';
import { LIMITS, type Sound } from '@brusio/shared';
import { api, ApiError } from '../lib/api';
import { playFile } from '../lib/sounds';
import { useApp, useSettings } from '../lib/store';

export function Soundboard() {
  const sounds = useApp((s) => s.sounds);
  const channelId = useApp((s) => s.channelId);
  const connected = useApp((s) => s.conn === 'connected');
  const me = useApp((s) => s.me)!;
  const vol = useSettings((s) => s.settings.soundboardVolume);
  const patch = useSettings((s) => s.patch);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [, tick] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);

  const cooling = cooldownUntil > Date.now();
  useEffect(() => {
    if (!cooling) return;
    const t = setTimeout(() => tick((x) => x + 1), cooldownUntil - Date.now() + 20);
    return () => clearTimeout(t);
  }, [cooldownUntil, cooling]);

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

  async function del(s: Sound) {
    if (confirmDel !== s.id) return setConfirmDel(s.id);
    setConfirmDel(null);
    await api.deleteSound(s.id).catch((e: ApiError) => setErr(e.userMessage ?? 'Eliminazione non riuscita'));
  }

  return (
    <section className="soundboard">
      <header className="row">
        <h3>Soundboard</h3>
        <div className="sb-vol" title="Volume dei suoni (solo per te)">
          <Volume1 size={16} className="dim" />
          <input type="range" min={0} max={1.5} step={0.05} value={vol} onChange={(e) => patch({ soundboardVolume: Number(e.target.value) })} />
          <span className="dim small">{Math.round(vol * 100)}%</span>
        </div>
        <button onClick={() => setUploadOpen(true)}>
          <Plus size={16} /> Carica
        </button>
      </header>
      {err && <p className="error small">{err}</p>}
      {sounds.length === 0 ? (
        <p className="dim small">Ancora nessun suono: caricane uno (massimo {LIMITS.boardMaxMs / 1000} s).</p>
      ) : (
        <div className={`sb-grid ${cooling ? 'cooling' : ''}`}>
          {sounds.map((s) => {
            const canDelete = s.ownerId === me.id || me.role === 'admin';
            return (
              <div key={s.id} className="sb-item">
                <button
                  className="sb-btn"
                  disabled={!connected || cooling}
                  onClick={() => void play(s)}
                  title={`${s.name} · di ${s.ownerName} · ${(s.durationMs / 1000).toFixed(1)} s`}
                >
                  <span className="sb-emoji">{s.emoji ?? '🔊'}</span>
                  <span className="sb-name">{s.name}</span>
                </button>
                {canDelete && (
                  <button className={`sb-del ${confirmDel === s.id ? 'confirm' : ''}`} onClick={() => void del(s)} title={confirmDel === s.id ? 'Clicca di nuovo per eliminare' : 'Elimina'}>
                    {confirmDel === s.id ? 'Elimina?' : <Trash2 size={12} />}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {cooling && <div className="sb-cooldown" style={{ animationDuration: `${cooldownUntil - Date.now()}ms` }} key={cooldownUntil} />}
      {uploadOpen && <UploadDialog onClose={() => setUploadOpen(false)} />}
    </section>
  );
}

function UploadDialog({ onClose }: { onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<Sound | null>(null);
  const preview = useRef<HTMLAudioElement | null>(null);

  function pick(f: File | undefined) {
    setErr(null);
    if (!f) return;
    if (f.size > LIMITS.uploadMaxBytes) return setErr('File troppo grande: massimo 1 MB');
    setFile(f);
    if (!name) setName(f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 32));
  }

  async function upload() {
    if (!file) return;
    setBusy(true);
    setErr(null);
    try {
      setDone(await api.uploadSound(file, name.trim(), emoji.trim()));
    } catch (e) {
      setErr(e instanceof ApiError ? (e.userMessage ?? 'Caricamento non riuscito') : 'Caricamento non riuscito');
    } finally {
      setBusy(false);
    }
  }

  async function useAs(kind: 'entrySoundId' | 'exitSoundId') {
    if (!done) return;
    await api.setMySounds({ [kind]: done.id }).catch((e: ApiError) => setErr(e.userMessage ?? 'Non riuscito'));
    onClose();
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal small-modal" role="dialog" aria-label="Carica un suono">
        <nav className="modal-tabs">
          <strong style={{ padding: '6px 10px' }}>Carica un suono</strong>
          <div className="spacer" />
          <button className="icon" onClick={onClose}>
            <X size={20} />
          </button>
        </nav>
        <div className="modal-body settings">
          {!done ? (
            <>
              <p className="dim small">
                Qualsiasi file audio fino a 1 MB e {LIMITS.boardMaxMs / 1000} secondi. Il server toglie il silenzio iniziale e
                porta il volume allo stesso livello degli altri suoni.
              </p>
              <input type="file" accept="audio/*,video/*,.mp3,.ogg,.wav,.m4a,.opus,.webm,.flac" onChange={(e) => pick(e.target.files?.[0])} />
              {file && (
                <>
                  <div className="two-cols">
                    <label className="field">
                      <span>Nome</span>
                      <input value={name} onChange={(e) => setName(e.target.value)} maxLength={32} />
                    </label>
                    <label className="field">
                      <span>Emoji (facoltativa)</span>
                      <input value={emoji} onChange={(e) => setEmoji(e.target.value)} maxLength={16} placeholder="🔊" />
                    </label>
                  </div>
                  <div className="row">
                    <button
                      onClick={() => {
                        preview.current?.pause();
                        preview.current = new Audio(URL.createObjectURL(file));
                        void preview.current.play();
                      }}
                    >
                      Ascolta
                    </button>
                    <button className="primary" disabled={busy || !name.trim()} onClick={() => void upload()}>
                      {busy ? 'Conversione…' : 'Carica'}
                    </button>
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
                <button onClick={() => void playFile(done.file, useSettings.getState().settings.soundboardVolume)}>Ascolta</button>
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
          {err && <p className="error">{err}</p>}
        </div>
      </div>
    </div>
  );
}
