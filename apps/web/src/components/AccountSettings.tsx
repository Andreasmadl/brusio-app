import { GROUP_LABEL, pinProblem } from '@brusio/shared';
import { useEffect, useRef, useState } from 'react';
import { Camera, KeyRound, Trash2 } from 'lucide-react';
import { Avatar } from './Avatar';
import { NicknameField } from './NicknameField';
import { squareImage } from '../lib/image';
import { refreshUsers } from '../lib/sounds';
import type { PasskeyInfo } from '@brusio/shared';
import { api, ApiError } from '../lib/api';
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
        @{me.username} · gruppo <strong>{GROUP_LABEL[me.role]}</strong>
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

      <PinSection />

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

/** PIN per entrare senza passkey (nome utente + PIN) */
function PinSection() {
  const me = useApp((s) => s.me)!;
  const set = useApp((s) => s.set);
  const [open, setOpen] = useState(false);
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);

  async function save() {
    const bad = pinProblem(pin);
    if (bad) return setErr(bad);
    if (pin !== pin2) return setErr('I due PIN non sono uguali.');
    setErr(null);
    try {
      set({ me: await api.setPin(pin) });
      setMsg('PIN salvato.');
      setOpen(false);
      setPin('');
      setPin2('');
    } catch (e) {
      setErr(e instanceof ApiError ? (e.userMessage ?? 'Non riuscito') : 'Non riuscito');
    }
  }

  return (
    <>
      <h3>PIN</h3>
      <p className="dim small">
        Per entrare senza passkey: nome utente <code>{me.username}</code> (o il tuo nome) e un PIN di almeno 6 cifre. Dopo 5 errori
        l'account si blocca per 15 minuti. La passkey resta più sicura.
      </p>
      {me.hasPin && !open && (
        <div className="row">
          <span className="grow small ok">PIN impostato</span>
          <button onClick={() => (setOpen(true), setMsg(null))}>Cambia PIN</button>
          {confirmDel ? (
            <>
              <button
                className="danger"
                onClick={() =>
                  void api.clearPin().then((m) => {
                    set({ me: m });
                    setConfirmDel(false);
                    setMsg('PIN tolto.');
                  })
                }
              >
                Togli
              </button>
              <button onClick={() => setConfirmDel(false)}>No</button>
            </>
          ) : (
            <button onClick={() => setConfirmDel(true)}>Togli PIN…</button>
          )}
        </div>
      )}
      {!me.hasPin && !open && <button onClick={() => (setOpen(true), setMsg(null))}>Imposta un PIN</button>}
      {open && (
        <div className="row wrap">
          <input
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            placeholder="Nuovo PIN (6-12 cifre)"
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            maxLength={12}
          />
          <input
            value={pin2}
            onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))}
            placeholder="Ripeti il PIN"
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            maxLength={12}
          />
          <button className="primary" disabled={pin.length < 6 || pin2.length < 6} onClick={() => void save()}>
            Salva PIN
          </button>
          <button onClick={() => (setOpen(false), setErr(null))}>Annulla</button>
        </div>
      )}
      {err && <p className="error small">{err}</p>}
      {msg && <p className="ok small">{msg}</p>}
    </>
  );
}
