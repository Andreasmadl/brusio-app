import { useEffect, useRef, useState } from 'react';
import { Camera, KeyRound, Trash2 } from 'lucide-react';
import { Avatar } from './Avatar';
import { NicknameField } from './NicknameField';
import { squareImage } from '../lib/image';
import { refreshUsers } from '../lib/sounds';
import type { PasskeyInfo } from '@brusio/shared';
import { api } from '../lib/api';
import { addPasskey, passkeyError, passkeysSupported } from '../lib/passkey';
import { useApp } from '../lib/store';
import { leave } from '../lib/voice';

const fmt = (t: number | null) => (t ? new Date(t).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' }) : 'mai');

export function AccountSettings() {
  const me = useApp((s) => s.me)!;
  const set = useApp((s) => s.set);
  const [name, setName] = useState(me.displayName);
  const [keys, setKeys] = useState<PasskeyInfo[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);

  const hasPhoto = useApp((s) => !!s.users.find((u) => u.id === me.id)?.avatar);
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const reload = () => void api.myPasskeys().then(setKeys).catch(() => setKeys([]));

  async function pickPhoto(f: File | undefined) {
    if (!f) return;
    setErr(null);
    setMsg(null);
    if (f.size > 25 * 1024 * 1024) return setErr('Immagine troppo grande.');
    setUploading(true);
    try {
      await api.uploadAvatar(await squareImage(f));
      await refreshUsers();
      setMsg('Foto aggiornata.');
    } catch (e) {
      setErr(e instanceof Error && e.message && !/^[a-z_]+$/.test(e.message) ? e.message : 'Non sono riuscito a usare questa immagine.');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }
  useEffect(reload, []);

  async function saveName() {
    setErr(null);
    try {
      const m = await api.setProfile(name.trim());
      set({ me: m });
      setMsg('Nome salvato.');
    } catch (e) {
      setErr(passkeyError(e));
    }
  }

  async function add() {
    setErr(null);
    setMsg(null);
    try {
      await addPasskey();
      setMsg('Passkey aggiunta.');
      reload();
    } catch (e) {
      setErr(passkeyError(e));
    }
  }

  return (
    <div className="settings">
      <h3>Profilo</h3>
      <div className="profile-photo">
        <Avatar name={me.displayName} userId={me.id} size={72} />
        <div className="photo-actions">
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => void pickPhoto(e.target.files?.[0])} />
          <button onClick={() => fileRef.current?.click()} disabled={uploading}>
            <Camera size={16} /> {uploading ? 'Carico…' : hasPhoto ? 'Cambia foto' : 'Aggiungi foto'}
          </button>
          {hasPhoto && (
            <button
              className="link"
              onClick={() =>
                void api
                  .deleteAvatar()
                  .then(() => refreshUsers())
                  .catch(() => setErr('Non sono riuscito a togliere la foto.'))
              }
            >
              Rimuovi foto
            </button>
          )}
          <span className="dim small">Viene ritagliata quadrata al centro.</span>
        </div>
      </div>
      <div className="row">
        <input value={name} maxLength={32} onChange={(e) => setName(e.target.value)} aria-label="Nome visibile" />
        <button disabled={name.trim() === me.displayName || name.trim().length < 2} onClick={() => void saveName()}>
          Salva nome
        </button>
      </div>
      <p className="dim small">
        @{me.username} {me.role === 'admin' && <span className="badge">admin</span>}
      </p>

      <h3>Passkey</h3>
      <p className="dim small">
        Servono per entrare senza password (Windows Hello, impronta, telefono). Aggiungine una per ogni dispositivo che usi, o
        usa quella del telefono col QR.
      </p>
      {keys === null ? (
        <p className="dim small">…</p>
      ) : keys.length === 0 ? (
        <p className="warn small">Non hai ancora una passkey: se perdi questa sessione dovrai chiedere un codice all'admin.</p>
      ) : (
        <ul className="list">
          {keys.map((k) => (
            <li key={k.id}>
              <KeyRound size={16} className="dim" />
              <span className="grow">
                {k.label}
                <span className="dim small block">
                  creata {fmt(k.createdAt)} · ultimo uso {fmt(k.lastUsedAt)}
                </span>
              </span>
              {confirmDel === k.id ? (
                <>
                  <button
                    className="danger"
                    onClick={() =>
                      void api
                        .deletePasskey(k.id)
                        .then(reload)
                        .finally(() => setConfirmDel(null))
                    }
                  >
                    Elimina
                  </button>
                  <button onClick={() => setConfirmDel(null)}>No</button>
                </>
              ) : (
                <button className="icon" title="Elimina passkey" onClick={() => setConfirmDel(k.id)}>
                  <Trash2 size={16} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {passkeysSupported() && (
        <button onClick={() => void add()}>
          <KeyRound size={16} /> Aggiungi una passkey
        </button>
      )}
      {msg && <p className="ok small">{msg}</p>}
      {err && <p className="error">{err}</p>}

      <Nicknames />

      <h3>Uscita</h3>
      <button
        className="danger"
        onClick={async () => {
          await leave();
          await api.logout().catch(() => {});
          set({ me: null, settingsOpen: false });
        }}
      >
        Esci da Brusio
      </button>
    </div>
  );
}

function Nicknames() {
  const me = useApp((s) => s.me)!;
  const users = useApp((s) => s.users).filter((u) => u.id !== me.id);
  if (!users.length) return null;
  return (
    <>
      <h3>Soprannomi</h3>
      <p className="dim small">
        Dai un soprannome agli amici: lo vedi solo tu, al posto del loro nome, su tutti i tuoi dispositivi. Lascia vuoto per
        il nome vero.
      </p>
      <ul className="list">
        {users.map((u) => (
          <li key={u.id}>
            <Avatar name={u.displayName} userId={u.id} size={28} />
            <span className="grow">{u.displayName}</span>
            <NicknameField userId={u.id} realName={u.displayName} compact />
          </li>
        ))}
      </ul>
    </>
  );
}
