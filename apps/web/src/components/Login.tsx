import { useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { loginWithPasskey, passkeyError, passkeysSupported } from '../lib/passkey';
import { useApp } from '../lib/store';

export function Login() {
  const set = useApp((s) => s.set);
  const [showCode, setShowCode] = useState(!passkeysSupported());
  const [code, setCode] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function withPasskey() {
    setBusy(true);
    setErr(null);
    try {
      set({ me: await loginWithPasskey() });
    } catch (e) {
      setErr(passkeyError(e));
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      set({ me: await api.loginWithCode(code.trim()) });
    } catch (e) {
      setErr(e instanceof ApiError && e.status === 429 ? 'Troppi tentativi: riprova tra qualche minuto.' : 'Codice non valido o scaduto.');
    } finally {
      setBusy(false);
    }
  }

  async function submitPin(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      set({ me: await api.loginWithPin(username.trim(), pin) });
    } catch (e) {
      setErr(e instanceof ApiError ? (e.userMessage ?? 'Accesso non riuscito.') : 'Accesso non riuscito.');
      setPin('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <div className="login-card">
        <img src="/logo.svg" alt="" width={64} height={64} />
        <h1>Brusio</h1>
        {passkeysSupported() && (
          <>
            <p className="dim">Entra con la tua passkey: Windows Hello, impronta o telefono.</p>
            <button className="primary wide" onClick={() => void withPasskey()} disabled={busy}>
              <KeyRound size={18} /> {busy && !showCode ? 'Un attimo…' : 'Entra con passkey'}
            </button>
          </>
        )}
        {showPin ? (
          <form className="code-form" onSubmit={submitPin}>
            <p className="dim small">Con nome utente e PIN:</p>
            <input
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Nome utente"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={40}
            />
            <input
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
              placeholder="PIN"
              type="password"
              inputMode="numeric"
              autoComplete="current-password"
              maxLength={12}
            />
            <button disabled={busy || !username.trim() || pin.length < 6}>Entra col PIN</button>
          </form>
        ) : (
          <button className="link" onClick={() => setShowPin(true)}>
            Entra con nome utente e PIN
          </button>
        )}
        {showCode ? (
          <form className="code-form" onSubmit={submit}>
            <p className="dim small">Oppure con il codice che ti ha dato l'admin:</p>
            <input
              autoFocus={!passkeysSupported()}
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="XXXX-XXXX"
              autoComplete="one-time-code"
              spellCheck={false}
              maxLength={20}
            />
            <button disabled={busy || code.trim().length < 6}>Entra col codice</button>
          </form>
        ) : (
          <button className="link" onClick={() => setShowCode(true)}>
            Ho un codice d'accesso
          </button>
        )}
        {err && <p className="error">{err}</p>}
        <p className="dim small">Non hai un account? Chiedi un link d'invito all'admin.</p>
      </div>
    </div>
  );
}
