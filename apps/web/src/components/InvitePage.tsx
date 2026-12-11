import { useEffect, useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';
import type { InviteInfo } from '@brusio/shared';
import { api } from '../lib/api';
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

  const nameOk = name.trim().length >= 2 && name.trim().length <= 32;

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
          <form className="code-form" onSubmit={create}>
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
            {passkeysSupported() && (
              <button className="primary wide" disabled={busy || !nameOk}>
                <KeyRound size={18} /> {busy ? 'Un attimo…' : 'Crea account con passkey'}
              </button>
            )}
            {failedOnce && (
              <button type="button" disabled={busy || !nameOk} onClick={() => void withoutPasskey()}>
                Continua senza passkey
              </button>
            )}
            {failedOnce && (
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
