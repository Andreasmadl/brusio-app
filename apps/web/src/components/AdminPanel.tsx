import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Camera, Copy, Pencil, Trash2 } from 'lucide-react';
import { squareImage } from '../lib/image';
import {
  canModerate,
  DEFAULT_PERMS,
  GROUP_LABEL,
  GROUPS,
  LOWER_GROUPS,
  PERM_INFO,
  type AdminInvite,
  type AdminUser,
  type CreatedInvite,
  type InviteKind,
  type Perms,
  type Role,
} from '@brusio/shared';
import { api, ApiError } from '../lib/api';
import { useApp } from '../lib/store';
import { Avatar } from './Avatar';

const when = (t: number | null) =>
  t ? new Date(t).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
const errText = (e: unknown) => (e instanceof ApiError ? (e.message !== e.code ? e.message : e.code.replace(/_/g, ' ')) : String(e));

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function AdminPanel() {
  const [err, setErr] = useState<string | null>(null);
  const me = useApp((s) => s.me)!;
  const p = me.perms;
  return (
    <div className="settings">
      {err && <p className="error">{err}</p>}
      {me.role === 'admin' && <Group onError={setErr} />}
      {p.invites && <Invites onError={setErr} />}
      {(p.users || me.role === 'admin') && <Users onError={setErr} />}
      {p.channels && <Channels onError={setErr} />}
      {me.role === 'admin' && <Permissions onError={setErr} />}
    </div>
  );
}

/** sceglie un'immagine, la ritaglia quadrata nel browser e la passa a «send» */
function ImageButton({ title, onPick, onError }: { title: string; onPick: (img: Blob) => Promise<unknown>; onError: (s: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  async function pick(f: File | undefined) {
    if (!f) return;
    setBusy(true);
    onError(null);
    try {
      await onPick(await squareImage(f));
    } catch (e) {
      onError(errText(e));
    } finally {
      setBusy(false);
      if (ref.current) ref.current.value = '';
    }
  }
  return (
    <>
      <input ref={ref} type="file" accept="image/*" hidden onChange={(e) => void pick(e.target.files?.[0])} />
      <button className="icon" title={title} disabled={busy} onClick={() => ref.current?.click()}>
        <Camera size={16} />
      </button>
    </>
  );
}

function Group({ onError }: { onError: (s: string | null) => void }) {
  const group = useApp((s) => s.group);
  const set = useApp((s) => s.set);
  const [name, setName] = useState(group.name ?? '');
  const save = (p: Promise<import('@brusio/shared').GroupInfo>) =>
    void p.then((g) => set({ group: g })).catch((e) => onError(errText(e)));
  return (
    <>
      <h3>Gruppo</h3>
      <p className="dim small">Nome e immagine che tutti vedono in alto a sinistra e nella pagina di benvenuto.</p>
      <div className="img-pick">
        <img src={group.icon ? `/avatars/${group.icon}` : '/logo.svg'} alt="" />
        <ImageButton title="Cambia immagine del gruppo" onError={onError} onPick={(img) => api.adminGroupIcon(img).then((g) => set({ group: g }))} />
        {group.icon && (
          <button className="link small" onClick={() => save(api.adminClearGroupIcon())}>
            togli immagine
          </button>
        )}
      </div>
      <div className="row">
        <input value={name} maxLength={32} onChange={(e) => setName(e.target.value)} placeholder="Nome del gruppo (vuoto = Brusio)" />
        <button disabled={name.trim() === (group.name ?? '')} onClick={() => save(api.adminSetGroupName(name.trim()))}>
          Salva nome
        </button>
      </div>
    </>
  );
}

/** gruppi che posso assegnare (a una persona o a un invito) */
function assignable(me: Role, forInvite: boolean): Role[] {
  if (me === 'admin') return forInvite ? ['moderatore', ...LOWER_GROUPS] : GROUPS;
  return LOWER_GROUPS;
}

function Permissions({ onError }: { onError: (s: string | null) => void }) {
  const [perms, setPerms] = useState<Record<Role, Perms> | null>(null);
  useEffect(() => void api.adminPerms().then(setPerms).catch((e) => onError(errText(e))), []);
  if (!perms) return null;
  const save = (g: Role, key: keyof Perms, value: boolean | number) => {
    onError(null);
    setPerms({ ...perms, [g]: { ...perms[g], [key]: value } }); // subito a schermo, poi conferma dal server
    void api.adminSetPerm(g, key, value).then(setPerms).catch((e) => {
      onError(errText(e));
      void api.adminPerms().then(setPerms);
    });
  };
  const editable = GROUPS.filter((g) => g !== 'admin');
  const changed = (g: Role) => PERM_INFO.some((i) => perms[g][i.key] !== DEFAULT_PERMS[g][i.key]);
  return (
    <>
      <h3>Permessi dei gruppi</h3>
      <p className="dim small">
        Le modifiche valgono subito, anche per chi è già in un canale. L'admin può sempre tutto. Chi entra con un invito va nel gruppo scelto
        nell'invito (di solito Amici).
      </p>
      <div className="perm-table-wrap">
        <table className="perm-table">
          <thead>
            <tr>
              <th />
              {editable.map((g) => (
                <th key={g}>{GROUP_LABEL[g]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {PERM_INFO.map((info) => (
              <tr key={info.key}>
                <td>{info.label}</td>
                {editable.map((g) => {
                  const v = perms[g][info.key];
                  return (
                    <td key={g}>
                      {info.kind === 'bool' ? (
                        <input
                          type="checkbox"
                          checked={v as boolean}
                          aria-label={`${info.label} · ${GROUP_LABEL[g]}`}
                          onChange={(e) => save(g, info.key, e.target.checked)}
                        />
                      ) : (
                        <input
                          type="number"
                          min={info.min}
                          max={info.max}
                          value={v as number}
                          aria-label={`${info.label} · ${GROUP_LABEL[g]}`}
                          onChange={(e) => {
                            const n = Math.round(Number(e.target.value));
                            if (Number.isFinite(n) && n >= (info.min ?? 0) && n <= (info.max ?? 1e6)) save(g, info.key, n);
                          }}
                        />
                      )}
                      {info.unit && <span className="dim small"> {info.unit}</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr>
              <td className="dim small">Valori di partenza</td>
              {editable.map((g) => (
                <td key={g}>
                  <button
                    className="link small"
                    disabled={!changed(g)}
                    onClick={() => void api.adminResetPerms(g).then(setPerms).catch((e) => onError(errText(e)))}
                  >
                    ripristina
                  </button>
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </>
  );
}

function Invites({ onError }: { onError: (s: string | null) => void }) {
  const me = useApp((s) => s.me)!;
  const [list, setList] = useState<AdminInvite[]>([]);
  const [group, setGroup] = useState<Role>('amici');
  const [kind, setKind] = useState<InviteKind>('personale');
  const [hours, setHours] = useState(72);
  const [uses, setUses] = useState(15);
  const [note, setNote] = useState('');
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [copied, setCopied] = useState(false);
  const reload = () => void api.adminInvites().then(setList).catch((e) => onError(errText(e)));
  useEffect(reload, []);

  function pickKind(k: InviteKind) {
    setKind(k);
    setHours(k === 'gruppo' ? 168 : 72);
  }

  async function create() {
    onError(null);
    try {
      const inv = await api.adminCreateInvite(kind, hours, kind === 'gruppo' ? uses : 1, note, group);
      setCreated(inv);
      setCopied(await copy(inv.url));
      setNote('');
      reload();
    } catch (e) {
      onError(errText(e));
    }
  }

  const status = (i: AdminInvite) =>
    i.revoked ? 'annullato' : i.uses >= i.maxUses ? 'completo' : i.expiresAt < Date.now() ? 'scaduto' : 'attivo';

  return (
    <>
      <h3>Inviti</h3>
      <div className="segmented" role="radiogroup" aria-label="Tipo di invito">
        <button className={kind === 'personale' ? 'active' : ''} onClick={() => pickKind('personale')}>
          👤 Personale
        </button>
        <button className={kind === 'gruppo' ? 'active' : ''} onClick={() => pickKind('gruppo')}>
          👥 Gruppo
        </button>
      </div>
      <p className="dim small">
        {kind === 'personale'
          ? 'Un link per una sola persona: dopo che è entrata non vale più.'
          : 'Un solo link per tutta la compagnia: lo mandi nel gruppo WhatsApp e ognuno crea il suo account.'}
      </p>
      <div className="row wrap">
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={kind === 'gruppo' ? 'Nome del gruppo (facoltativo)' : 'Per chi (facoltativo)'}
          maxLength={60}
        />
        <select value={hours} onChange={(e) => setHours(Number(e.target.value))} aria-label="Scadenza">
          <option value={24}>1 giorno</option>
          <option value={72}>3 giorni</option>
          <option value={168}>7 giorni</option>
          <option value={720}>30 giorni</option>
        </select>
        {kind === 'gruppo' && (
          <select value={uses} onChange={(e) => setUses(Number(e.target.value))} aria-label="Quante persone">
            <option value={5}>fino a 5 persone</option>
            <option value={10}>fino a 10 persone</option>
            <option value={15}>fino a 15 persone</option>
            <option value={20}>fino a 20 persone</option>
          </select>
        )}
        <select value={group} onChange={(e) => setGroup(e.target.value as Role)} aria-label="Gruppo di chi entra">
          {assignable(me.role, true).map((g) => (
            <option key={g} value={g}>
              entra in: {GROUP_LABEL[g]}
            </option>
          ))}
        </select>
        <button className="primary" onClick={() => void create()}>
          Crea link
        </button>
      </div>
      {created && (
        <div className="invite-created">
          <code>{created.url}</code>
          <button className="icon" title="Copia" onClick={() => void copy(created.url).then(setCopied)}>
            <Copy size={16} />
          </button>
          <span className="small ok">{copied ? 'Copiato!' : ''}</span>
          <p className="dim small block">Il link si vede solo adesso: mandalo su WhatsApp o Telegram.</p>
        </div>
      )}
      {list.length > 0 && (
        <ul className="list">
          {list.map((i) => {
            const st = status(i);
            return (
              <li key={i.id} className={st === 'attivo' ? '' : 'disabled'}>
                <span>{i.kind === 'gruppo' ? '👥' : '👤'}</span>
                <span className="grow">
                  {i.note ?? (i.kind === 'gruppo' ? 'Invito di gruppo' : 'Invito personale')}{' '}
                  <span className="dim small">
                    · {st}
                    {i.group !== 'amici' && ` · ${GROUP_LABEL[i.group]}`}
                    {i.kind === 'gruppo' && ` · ${i.uses}/${i.maxUses}`}
                    {st === 'attivo' && ` · scade ${when(i.expiresAt)}`}
                  </span>
                  {i.joined.length > 0 && <span className="small block">Entrati: {i.joined.join(', ')}</span>}
                </span>
                {st === 'attivo' && <button onClick={() => void api.adminRevokeInvite(i.id).then(reload)}>Annulla</button>}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function Users({ onError }: { onError: (s: string | null) => void }) {
  const me = useApp((s) => s.me)!;
  const [list, setList] = useState<AdminUser[]>([]);
  const [code, setCode] = useState<{ id: string; code: string } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const reload = () => void api.adminUsers().then(setList).catch((e) => onError(errText(e)));
  useEffect(reload, []);

  const act = (p: Promise<unknown>) =>
    void p
      .then(reload)
      .catch((e) => onError(errText(e)))
      .finally(() => setConfirm(null));

  return (
    <>
      <h3>Persone ({list.filter((u) => !u.disabled).length})</h3>
      <p className="dim small">Il gruppo decide cosa può fare ognuno (vedi «Permessi dei gruppi»).</p>
      <ul className="list">
        {list.map((u) => (
          <li key={u.id} className={u.disabled ? 'disabled' : ''}>
            <Avatar name={u.displayName} userId={u.id} size={32} />
            <span className="grow">
              {u.displayName} {u.role !== 'amici' && <span className={`group-pill g-${u.role}`}>{GROUP_LABEL[u.role]}</span>}
              {u.disabled && <span className="badge off">bloccato</span>}
              <span className="dim small block">
                @{u.username} · {u.passkeys ? `${u.passkeys} passkey` : 'nessuna passkey'}
                {u.hasPin && ' · PIN'} · visto {when(u.lastSeenAt)}
              </span>
              {code?.id === u.id && (
                <span className="small block">
                  Codice (24 h, una volta): <code>{code.code}</code>
                </span>
              )}
            </span>
            {u.id !== me.id && !u.disabled && canModerate(me.role, u.role) && me.perms.users && (
              <select
                value={u.role}
                aria-label={`Gruppo di ${u.displayName}`}
                onChange={(e) => act(api.adminUpdateUser(u.id, { role: e.target.value as Role }))}
              >
                {assignable(me.role, false).map((g) => (
                  <option key={g} value={g}>
                    {GROUP_LABEL[g]}
                  </option>
                ))}
              </select>
            )}
            {me.role === 'admin' && u.hasPin && (
              <button title="Toglie il PIN (dimenticato): potrà sceglierne uno nuovo dopo un codice di riserva" onClick={() => act(api.adminClearPin(u.id))}>
                Togli PIN
              </button>
            )}
            {me.role === 'admin' && !u.disabled && (
              <button
                title="Codice d'accesso di riserva (PC nuovo, passkey persa)"
                onClick={() =>
                  void api
                    .adminUserCode(u.id)
                    .then((r) => setCode({ id: u.id, code: r.code }))
                    .catch((e) => onError(errText(e)))
                }
              >
                Codice
              </button>
            )}
            {u.id !== me.id &&
              me.role === 'admin' &&
              (confirm === u.id ? (
                <>
                  <button
                    className="danger"
                    onClick={() => act(api.adminUpdateUser(u.id, { disabled: !u.disabled }))}
                  >
                    {u.disabled ? 'Sblocca' : 'Blocca'}
                  </button>
                  <button onClick={() => setConfirm(null)}>No</button>
                </>
              ) : (
                <button onClick={() => setConfirm(u.id)}>{u.disabled ? 'Sblocca…' : 'Blocca…'}</button>
              ))}
          </li>
        ))}
      </ul>
    </>
  );
}

function Channels({ onError }: { onError: (s: string | null) => void }) {
  const channels = useApp((s) => s.channels);
  const set = useApp((s) => s.set);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);

  const act = (p: Promise<typeof channels>) =>
    void p
      .then((c) => set({ channels: c }))
      .catch((e) => onError(errText(e)))
      .finally(() => {
        setConfirm(null);
        setEditing(null);
      });

  return (
    <>
      <h3>Canali</h3>
      <ul className="list">
        {channels.map((c, i) => (
          <li key={c.id}>
            {editing?.id === c.id ? (
              <>
                <input
                  className="grow"
                  autoFocus
                  value={editing.name}
                  maxLength={32}
                  onChange={(e) => setEditing({ id: c.id, name: e.target.value })}
                  onKeyDown={(e) => e.key === 'Enter' && act(api.adminUpdateChannel(c.id, { name: editing.name }))}
                />
                <button className="primary" onClick={() => act(api.adminUpdateChannel(c.id, { name: editing.name }))}>
                  Salva
                </button>
              </>
            ) : (
              <>
                {c.icon && <img className="ch-icon" src={`/avatars/${c.icon}`} alt="" width={24} height={24} />}
                <span className="grow">{c.name}</span>
                <ImageButton
                  title="Immagine del canale"
                  onError={onError}
                  onPick={(img) => api.adminChannelIcon(c.id, img).then((ch) => set({ channels: ch }))}
                />
                {c.icon && (
                  <button className="link small" title="Togli l'immagine" onClick={() => act(api.adminClearChannelIcon(c.id))}>
                    togli
                  </button>
                )}
                <button className="icon" title="Su" disabled={i === 0} onClick={() => act(api.adminUpdateChannel(c.id, { move: 'up' }))}>
                  <ArrowUp size={16} />
                </button>
                <button
                  className="icon"
                  title="Giù"
                  disabled={i === channels.length - 1}
                  onClick={() => act(api.adminUpdateChannel(c.id, { move: 'down' }))}
                >
                  <ArrowDown size={16} />
                </button>
                <button className="icon" title="Rinomina" onClick={() => setEditing({ id: c.id, name: c.name })}>
                  <Pencil size={16} />
                </button>
                {confirm === c.id ? (
                  <>
                    <button className="danger" onClick={() => act(api.adminDeleteChannel(c.id))}>
                      Elimina
                    </button>
                    <button onClick={() => setConfirm(null)}>No</button>
                  </>
                ) : (
                  <button className="icon" title="Elimina canale" onClick={() => setConfirm(c.id)}>
                    <Trash2 size={16} />
                  </button>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      <div className="row">
        <input value={name} maxLength={32} onChange={(e) => setName(e.target.value)} placeholder="Nuovo canale" />
        <button
          disabled={name.trim().length < 2}
          onClick={() => {
            act(api.adminCreateChannel(name));
            setName('');
          }}
        >
          Aggiungi
        </button>
      </div>
    </>
  );
}
