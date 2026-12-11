import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Plus, Search, Trash2, Volume1, X } from 'lucide-react';
import { LIMITS, type Sound } from '@brusio/shared';
import { api, ApiError } from '../lib/api';
import { MIN_SOUND_VOLUME, playFile, soundVolume } from '../lib/sounds';
import { useApp, useSettings } from '../lib/store';

export function Soundboard() {
  const sounds = useApp((s) => s.sounds);
  const channelId = useApp((s) => s.channelId);
  const connected = useApp((s) => s.conn === 'connected');
  const me = useApp((s) => s.me)!;
  const last = useApp((s) => s.lastSound);
  const vol = useSettings((s) => s.settings.soundboardVolume);
  const collapsed = useSettings((s) => s.settings.soundboardCollapsed ?? false);
  const patch = useSettings((s) => s.patch);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [, tick] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const minVol = me.perms.muteOthers ? 0 : MIN_SOUND_VOLUME;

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
    <section className={`soundboard ${collapsed ? 'collapsed' : ''}`}>
      <header className="sb-head">
        <button className="sb-title" onClick={() => patch({ soundboardCollapsed: !collapsed })} title={collapsed ? 'Apri la soundboard' : 'Chiudi la soundboard'}>
          {collapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          <h3>Soundboard</h3>
          <span className="sb-count">{sounds.length}</span>
        </button>
        {!collapsed && sounds.length > 8 && (
          <label className="sb-search">
            <Search size={14} className="dim" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca…" aria-label="Cerca un suono" />
            {q && (
              <button className="icon" onClick={() => setQ('')} aria-label="Pulisci">
                <X size={12} />
              </button>
            )}
          </label>
        )}
        <div className="spacer" />
        <div className="sb-vol" title="Volume dei suoni (solo per te)">
          <Volume1 size={16} className="dim" />
          <input
            type="range"
            min={minVol}
            max={1.5}
            step={0.05}
            value={Math.max(vol, minVol)}
            onChange={(e) => patch({ soundboardVolume: Number(e.target.value) })}
          />
          <span className="dim small sb-pct">{Math.round(Math.max(vol, minVol) * 100)}%</span>
        </div>
        {me.perms.upload && (
          <button className="sb-add" onClick={() => setUploadOpen(true)}>
            <Plus size={16} /> Carica
          </button>
        )}
      </header>
      {!collapsed && (
        <>
          {err && <p className="error small">{err}</p>}
          {!me.perms.play && <p className="dim small sb-hint">Il tuo gruppo può solo ascoltare i suoni.</p>}
          {me.perms.play && !connected && sounds.length > 0 && <p className="dim small sb-hint">Entra in un canale per far partire i suoni.</p>}
          {sounds.length === 0 ? (
            <p className="dim small">Ancora nessun suono{me.perms.upload ? `: caricane uno (massimo ${LIMITS.boardMaxMs / 1000} s)` : ''}.</p>
          ) : list.length === 0 ? (
            <p className="dim small">Nessun suono con «{q}».</p>
          ) : (
            <div className={`sb-grid ${cooling ? 'cooling' : ''}`}>
              {list.map((s) => {
                const canDelete = s.ownerId === me.id || me.perms.deleteAny;
                const isPlaying = playing === s.id;
                return (
                  <div key={s.id} className={`sb-item ${isPlaying ? 'playing' : ''}`}>
                    <button
                      className="sb-btn"
                      disabled={!connected || cooling || !me.perms.play}
                      onClick={() => void play(s)}
                      title={`${s.name} · caricato da ${s.ownerName} · ${(s.durationMs / 1000).toFixed(1)} s${isPlaying && last ? ` · fatto partire da ${last.by}` : ''}`}
                    >
                      <span className="sb-emoji">{s.emoji ?? '🔊'}</span>
                      <span className="sb-name">{s.name}</span>
                      <span className="sb-dur">{(s.durationMs / 1000).toFixed(1)} s</span>
                    </button>
                    {canDelete && (
                      <button
                        className={`sb-del ${confirmDel === s.id ? 'confirm' : ''}`}
                        onClick={() => void del(s)}
                        onMouseLeave={() => confirmDel === s.id && setConfirmDel(null)}
                        title={confirmDel === s.id ? 'Clicca di nuovo per eliminare' : 'Elimina'}
                      >
                        {confirmDel === s.id ? 'Elimina?' : <Trash2 size={12} />}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {cooling && <div className="sb-cooldown" style={{ animationDuration: `${cooldownUntil - Date.now()}ms` }} key={cooldownUntil} />}
        </>
      )}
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
                <button onClick={() => void playFile(done.file, soundVolume())}>Ascolta</button>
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
