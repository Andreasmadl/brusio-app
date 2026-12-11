import { pinProblem } from '@brusio/shared';
import { useEffect, useRef, useState } from 'react';
import { Camera, KeyRound, Trash2 } from 'lucide-react';
import { AvatarStatus, hue } from './Avatar';
import { ProfileBody } from './ProfileCard';
import { squareImage } from '../lib/image';
import { refreshUsers } from '../lib/sounds';
import type { PasskeyInfo } from '@brusio/shared';
import { api, ApiError } from '../lib/api';
import { addPasskey, passkeyError, passkeysSupported } from '../lib/passkey';
import { useApp } from '../lib/store';

const fmt = (t: number | null) => (t ? new Date(t).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' }) : 'mai');

/** Il mio account: nome utente, passkey, PIN, uscita. Il profilo (foto, bio…) è nella sezione Profilo. */
export function AccountSettings() {
  const me = useApp((s) => s.me)!;
  const roles = useApp((s) => s.roles);
  const [keys, setKeys] = useState<PasskeyInfo[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const reload = () => void api.myPasskeys().then(setKeys).catch(() => setKeys([]));
  useEffect(reload, []);
  const myRoles = roles.filter((r) => !r.isDefault && me.roles.includes(r.id));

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
      <h2>Il mio account</h2>
      <div className="account-card">
        <div className="pc-banner" style={{ background: me.bannerColor ?? hue(me.displayName) }} />
        <div className="ac-row">
          <AvatarStatus name={me.displayName} userId={me.id} size={72} ring="var(--bg-float)" />
          <div className="grow">
            <div className="ac-name">{me.displayName}</div>
            <div className="dim small">@{me.username}</div>
          </div>
        </div>
        <div className="ac-fields">
          <div>
            <span className="ac-label">Nome utente</span>
            <span>{me.username}</span>
          </div>
          <div>
            <span className="ac-label">Ruoli</span>
            <span>
              {me.isOwner && '👑 Proprietario '}
              {myRoles.map((r) => r.name).join(', ') || (me.isOwner ? '' : 'nessuno')}
            </span>
          </div>
        </div>
      </div>

      <h3>Passkey</h3>
      <p className="dim small">Il modo più sicuro per entrare: Windows Hello, impronta o telefono. Aggiungine una per ogni dispositivo.</p>
      {keys === null ? (
        <p className="dim small">…</p>
      ) : keys.length === 0 ? (
        <p className="warn small">Non hai ancora una passkey: se perdi questa sessione ti serve un PIN o un codice dall'admin.</p>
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
                  <button className="danger" onClick={() => void api.deletePasskey(k.id).then(reload).finally(() => setConfirmDel(null))}>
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

      <PinSection />
    </div>
  );
}

const BANNERS = ['#556b2f', '#3f5a1e', '#6b8e3a', '#2f4a5a', '#5a2f4a', '#7a4a1e', '#4a3f6b', '#2b2d31'];

/** Profilo: foto, nome visibile, pronomi, «su di me», colore del banner, con l'anteprima a destra */
export function ProfileSettings() {
  const me = useApp((s) => s.me)!;
  const set = useApp((s) => s.set);
  const [name, setName] = useState(me.displayName);
  const [pronouns, setPronouns] = useState(me.pronouns ?? '');
  const [bio, setBio] = useState(me.bio ?? '');
  const [banner, setBanner] = useState<string | null>(me.bannerColor);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const hasPhoto = useApp((s) => !!s.users.find((u) => u.id === me.id)?.avatar);
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const dirty = name.trim() !== me.displayName || pronouns !== (me.pronouns ?? '') || bio !== (me.bio ?? '') || banner !== me.bannerColor;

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

  async function save() {
    setErr(null);
    try {
      const m = await api.setProfile({ displayName: name.trim(), pronouns: pronouns.trim() || null, bio: bio.trim() || null, bannerColor: banner });
      set({ me: m });
      await refreshUsers();
      setMsg('Profilo salvato.');
    } catch (e) {
      setErr(e instanceof ApiError ? (e.userMessage ?? 'Non riuscito') : 'Non riuscito');
    }
  }

  return (
    <div className="settings">
      <h2>Profilo</h2>
      <div className="profile-edit">
        <div className="pe-form">
          <label className="field">
            <span>Nome visibile</span>
            <input value={name} maxLength={32} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>Pronomi</span>
            <input value={pronouns} maxLength={40} placeholder="es. lui/lei" onChange={(e) => setPronouns(e.target.value)} />
          </label>
          <div className="field">
            <span>Foto</span>
            <div className="row">
              <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => void pickPhoto(e.target.files?.[0])} />
              <button className="primary" onClick={() => fileRef.current?.click()} disabled={uploading}>
                <Camera size={16} /> {uploading ? 'Carico…' : hasPhoto ? 'Cambia foto' : 'Carica foto'}
              </button>
              {hasPhoto && (
                <button className="link" onClick={() => void api.deleteAvatar().then(() => refreshUsers()).catch(() => setErr('Non sono riuscito a togliere la foto.'))}>
                  Rimuovi
                </button>
              )}
            </div>
          </div>
          <div className="field">
            <span>Colore del banner</span>
            <div className="swatches">
              {BANNERS.map((c) => (
                <button key={c} className={`swatch ${banner === c ? 'on' : ''}`} style={{ background: c }} onClick={() => setBanner(c)} title={c} />
              ))}
              <input type="color" value={banner ?? '#556b2f'} onChange={(e) => setBanner(e.target.value)} title="Altro colore" />
            </div>
          </div>
          <label className="field">
            <span>Su di me · {190 - bio.length}</span>
            <textarea value={bio} maxLength={190} rows={4} onChange={(e) => setBio(e.target.value)} placeholder="Due parole su di te, i giochi che fai…" />
          </label>
          <div className="row">
            <button className="primary" disabled={!dirty || name.trim().length < 2} onClick={() => void save()}>
              Salva modifiche
            </button>
            {dirty && (
              <button className="link" onClick={() => (setName(me.displayName), setPronouns(me.pronouns ?? ''), setBio(me.bio ?? ''), setBanner(me.bannerColor))}>
                Annulla
              </button>
            )}
          </div>
          {msg && <p className="ok small">{msg}</p>}
          {err && <p className="error">{err}</p>}
        </div>
        <div className="pe-preview">
          <span className="ac-label">Anteprima</span>
          <div className="profile-card static">
            <ProfileBody userId={me.id} preview={{ bio: bio || null, pronouns: pronouns || null, bannerColor: banner }} />
          </div>
        </div>
      </div>
    </div>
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
        Per entrare senza passkey: nome utente <code>{me.username}</code> e un PIN di almeno 6 cifre.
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
      {!open && <p className="dim tiny">Dopo 5 PIN sbagliati l'account si blocca per 15 minuti.</p>}
      {err && <p className="error small">{err}</p>}
      {msg && <p className="ok small">{msg}</p>}
    </>
  );
}
