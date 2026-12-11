import { pinProblem } from '@brusio/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';
import type { InviteInfo } from '@brusio/shared';
import { api, ApiError } from '../lib/api';
import { passkeyError, passkeysSupported, registerFromInvite } from '../lib/passkey';
import { useApp } from '../lib/store';

const REASONS: Record<string, string> = {
  scaduto: 'Questo invito è scaduto.',
  esaurito: 'Questo invito è già stato usato.',
  revocato: "Questo invito è stato annullato dall'admin.",
  inesistente: 'Questo link d’invito non esiste.',
};

/** /invito/<token>: scegli il nome e crea la passkey */
export function InvitePage({ token }: { token: string }) {
  const set = useApp((s) => s.set);
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [failedOnce, setFailedOnce] = useState(!passkeysSupported());
  const [usePin, setUsePin] = useState(false);
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [made, setMade] = useState<Awaited<ReturnType<typeof api.me>> | null>(null);

  useEffect(() => {
    api
      .invite(token)
      .then(setInfo)
      .catch(() => setInfo({ valid: false, reason: 'inesistente' }));
  }, [token]);

  const done = (me: Awaited<ReturnType<typeof api.me>>) => {
    history.replaceState(null, '', '/');
    set({ me, settingsOpen: false });
  };

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      done(await registerFromInvite(token, name.trim()));
    } catch (e) {
      setErr(passkeyError(e));
      setFailedOnce(true);
    } finally {
      setBusy(false);
    }
  }

  async function withoutPasskey() {
    setBusy(true);
    setErr(null);
    try {
      done(await api.inviteAccept(token, name.trim()));
    } catch (e) {
      setErr(passkeyError(e));
    } finally {
      setBusy(false);
    }
  }

  async function withPin(e: FormEvent) {
    e.preventDefault();
    const bad = pinProblem(pin);
    if (bad) return setErr(bad);
    if (pin !== pin2) return setErr('I due PIN non sono uguali.');
    setBusy(true);
    setErr(null);
    try {
      setMade(await api.inviteWithPin(token, name.trim(), pin)); // prima mostro il nome utente da ricordare
    } catch (e) {
      setErr(e instanceof ApiError ? (e.userMessage ?? 'Non riuscito') : 'Non riuscito');
    } finally {
      setBusy(false);
    }
  }

  const nameOk = name.trim().length >= 2 && name.trim().length <= 32;

  if (made) {
    return (
      <div className="login">
        <div className="login-card">
          <img src="/logo.svg" alt="" width={64} height={64} />
          <h1>Benvenuto, {made.displayName}!</h1>
          <p>Per entrare da un altro dispositivo ti servono:</p>
          <p>
            nome utente <code>{made.username}</code> (oppure il tuo nome) e il PIN che hai scelto.
          </p>
          <p className="dim small">Quando vuoi, in Impostazioni → Account puoi aggiungere una passkey: è più comoda e più sicura.</p>
          <button className="primary wide" onClick={() => done(made)}>
            Entra
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="login">
      <div className="login-card">
        <img src="/logo.svg" alt="" width={64} height={64} />
        <h1>Brusio</h1>
        {!info ? (
          <p className="dim">Controllo l'invito…</p>
        ) : !info.valid ? (
          <>
            <p>{REASONS[info.reason ?? 'inesistente']}</p>
            <p className="dim small">Chiedi un link nuovo a chi ti ha invitato.</p>
            <a className="button" href="/">
              Vai all'accesso
            </a>
          </>
        ) : (
          <form className="code-form" onSubmit={usePin ? withPin : create}>
            <p>
              <strong>{info.invitedBy}</strong> {info.kind === 'gruppo' ? 'ha invitato il gruppo' : 'ti ha invitato'} su Brusio.
            </p>
            {info.kind === 'gruppo' && !!info.joinedCount && (
              <p className="dim small">
                {info.joinedCount === 1 ? 'È già entrato 1 amico.' : `Sono già entrati ${info.joinedCount} amici.`}
              </p>
            )}
            <p className="dim small">Scegli il nome che vedranno gli altri, poi crea la tua passkey: niente password.</p>
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Il tuo nome"
              maxLength={32}
              autoComplete="nickname"
            />
            {usePin ? (
              <>
                <input
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                  placeholder="Scegli un PIN (6-12 cifre)"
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
                <button className="primary wide" disabled={busy || !nameOk || pin.length < 6 || pin2.length < 6}>
                  {busy ? 'Un attimo…' : 'Crea account con PIN'}
                </button>
                <button type="button" className="link" onClick={() => (setUsePin(false), setErr(null))}>
                  Torna alla passkey (consigliata)
                </button>
              </>
            ) : (
              <>
                {passkeysSupported() && (
                  <button className="primary wide" disabled={busy || !nameOk}>
                    <KeyRound size={18} /> {busy ? 'Un attimo…' : 'Crea account con passkey'}
                  </button>
                )}
                <button type="button" className="link" onClick={() => (setUsePin(true), setErr(null))}>
                  Preferisco nome utente e PIN
                </button>
              </>
            )}
            {failedOnce && !usePin && (
              <button type="button" disabled={busy || !nameOk} onClick={() => void withoutPasskey()}>
                Continua senza passkey
              </button>
            )}
            {failedOnce && !usePin && (
              <p className="dim small">
                Senza passkey resti collegato su questo dispositivo; la passkey la puoi aggiungere dopo da Impostazioni → Account.
              </p>
            )}
          </form>
        )}
        {err && <p className="error">{err}</p>}
      </div>
    </div>
  );
}
