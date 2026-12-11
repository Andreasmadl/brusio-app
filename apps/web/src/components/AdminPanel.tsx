// Pannello del gruppo (stile «Impostazioni server» di Discord): panoramica, ruoli e permessi,
// canali con i permessi per canale, membri con la gestione degli account, inviti.
// Il server ricontrolla ogni cosa: qui si mostrano solo i comandi che il mio ruolo può usare.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Camera, Check, ChevronRight, Copy, Plus, Slash, Trash2, X } from 'lucide-react';
import { squareImage } from '../lib/image';
import {
  CHANNEL_PERMS,
  PERM_INFO,
  pinProblem,
  type AdminInvite,
  type AdminUser,
  type ChannelOverride,
  type ChannelPermKey,
  type CreatedInvite,
  type InviteKind,
  type PermInfo,
  type Perms,
  type RoleInfo,
} from '@brusio/shared';
import { api, ApiError } from '../lib/api';
import { useApp } from '../lib/store';
import { Avatar } from './Avatar';
import { assignableRoles } from '../lib/roles';

const when = (t: number | null) =>
  t ? new Date(t).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'mai';
export const errText = (e: unknown) =>
  e instanceof ApiError ? (e.userMessage ?? (e.message !== e.code ? e.message : e.code.replace(/_/g, ' '))) : String(e);
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** testo lungo: una riga e il resto apribile */
export function More({ children, label = 'Più informazioni' }: { children: ReactNode; label?: string }) {
  return (
    <details className="more">
      <summary>{label}</summary>
      <div className="more-body">{children}</div>
    </details>
  );
}

function useErr() {
  const [err, setErr] = useState<string | null>(null);
  return { err, setErr, show: err ? <p className="error small">{err}</p> : null };
}

/** sceglie un'immagine, la ritaglia quadrata nel browser e la passa a «onPick» */
function ImageButton({ title, onPick, onError, label }: { title: string; onPick: (img: Blob) => Promise<unknown>; onError: (s: string | null) => void; label?: string }) {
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
      <button className={label ? '' : 'icon'} title={title} disabled={busy} onClick={() => ref.current?.click()}>
        <Camera size={16} /> {label}
      </button>
    </>
  );
}

// ── panoramica ───────────────────────────────────────────────────────────────
export function ServerOverview() {
  const group = useApp((s) => s.group);
  const channels = useApp((s) => s.channels);
  const set = useApp((s) => s.set);
  const { setErr, show } = useErr();
  const [name, setName] = useState(group.name ?? '');
  const save = (p: Promise<import('@brusio/shared').GroupInfo>) => void p.then((g) => set({ group: g })).catch((e) => setErr(errText(e)));
  return (
    <div className="settings">
      <h2>Panoramica</h2>
      <div className="overview">
        <div className="ov-icon">
          <img src={group.icon ? `/avatars/${group.icon}` : '/logo.svg'} alt="" />
          <ImageButton title="Cambia immagine del gruppo" label="Cambia" onError={setErr} onPick={(img) => api.adminGroupIcon(img).then((g) => set({ group: g }))} />
          {group.icon && (
            <button className="link small" onClick={() => save(api.adminClearGroupIcon())}>
              togli
            </button>
          )}
        </div>
        <label className="field grow">
          <span>Nome del gruppo</span>
          <div className="row">
            <input value={name} maxLength={32} onChange={(e) => setName(e.target.value)} placeholder="Brusio" />
            <button className="primary" disabled={name.trim() === (group.name ?? '')} onClick={() => save(api.adminSetGroup({ name: name.trim() }))}>
              Salva
            </button>
          </div>
        </label>
      </div>
      <h3>Canale inattivo (AFK)</h3>
      <p className="dim small">Chi resta in silenzio troppo a lungo viene spostato qui.</p>
      <div className="two-cols">
        <label className="field">
          <span>Canale</span>
          <select value={group.afkChannelId ?? ''} onChange={(e) => save(api.adminSetGroup({ afkChannelId: e.target.value || null }))}>
            <option value="">Nessuno</option>
            {channels.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Dopo</span>
          <select value={group.afkTimeoutMin} disabled={!group.afkChannelId} onChange={(e) => save(api.adminSetGroup({ afkTimeoutMin: Number(e.target.value) }))}>
            {[1, 5, 15, 30, 60].map((m) => (
              <option key={m} value={m}>
                {m === 60 ? '1 ora' : `${m} minut${m === 1 ? 'o' : 'i'}`}
              </option>
            ))}
          </select>
        </label>
      </div>
      {show}
    </div>
  );
}

// ── ruoli ────────────────────────────────────────────────────────────────────
const SECTIONS: PermInfo['section'][] = ['Generali', 'Membri', 'Voce', 'Soundboard'];
const COLORS = ['#e0a83a', '#5aa7e0', '#7fa34a', '#9aa0aa', '#c0504d', '#9b6dd6', '#d67ab1', '#4fb3a5', '#e07a3a', '#556b2f'];

export function RolesSettings() {
  const roles = useApp((s) => s.roles);
  const me = useApp((s) => s.me)!;
  const set = useApp((s) => s.set);
  const [sel, setSel] = useState<string | null>(null);
  const { setErr, show } = useErr();
  const cur = roles.find((r) => r.id === sel) ?? null;
  const editable = (r: RoleInfo) => me.perms.admin || me.isOwner || r.position < me.topPosition;
  const apply = (p: Promise<RoleInfo[]>) =>
    void p
      .then((r) => set({ roles: r }))
      .catch((e) => {
        setErr(errText(e));
        void api.roles().then((r) => set({ roles: r }));
      });

  if (cur) return <RoleEditor role={cur} canEdit={editable(cur)} onBack={() => setSel(null)} apply={apply} show={show} setErr={setErr} />;
  return (
    <div className="settings">
      <h2>Ruoli</h2>
      <p className="dim small">I ruoli decidono cosa può fare ognuno. Più in alto = più importante: si gestiscono solo i ruoli sotto il proprio.</p>
      <More>
        Tutti hanno il ruolo <strong>@everyone</strong>; gli altri si aggiungono sopra e i permessi si sommano (basta un ruolo che dice sì). Nei
        canali si possono fare eccezioni (Canali → un canale → Permessi). Il proprietario del gruppo può sempre tutto.
      </More>
      <div className="row">
        <span className="spacer" />
        <button className="primary" onClick={() => apply(api.adminCreateRole('Nuovo ruolo'))}>
          <Plus size={16} /> Crea ruolo
        </button>
      </div>
      {show}
      <ul className="role-list">
        {roles.map((r, i) => (
          <li key={r.id} className={editable(r) ? '' : 'locked'}>
            <button className="role-row" onClick={() => setSel(r.id)}>
              <span className="role-dot big" style={{ background: r.color ?? '#99a' }} />
              <span className="grow">
                <span className="role-name">{r.isDefault ? '@everyone' : r.name}</span>
                <span className="dim small block">{r.isDefault ? 'tutti' : `${r.memberCount} ${r.memberCount === 1 ? 'membro' : 'membri'}`}{r.perms.admin ? ' · amministratore' : ''}</span>
              </span>
              <ChevronRight size={16} className="dim" />
            </button>
            {!r.isDefault && editable(r) && (
              <span className="role-move">
                <button className="icon" title="Su" disabled={i === 0 || !editable(roles[i - 1]!)} onClick={() => apply(api.adminUpdateRole(r.id, { move: 'up' }))}>
                  <ArrowUp size={14} />
                </button>
                <button className="icon" title="Giù" disabled={roles[i + 1]?.isDefault ?? true} onClick={() => apply(api.adminUpdateRole(r.id, { move: 'down' }))}>
                  <ArrowDown size={14} />
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function RoleEditor({
  role,
  canEdit,
  onBack,
  apply,
  show,
  setErr,
}: {
  role: RoleInfo;
  canEdit: boolean;
  onBack: () => void;
  apply: (p: Promise<RoleInfo[]>) => void;
  show: ReactNode;
  setErr: (s: string | null) => void;
}) {
  const me = useApp((s) => s.me)!;
  const users = useApp((s) => s.users);
  const [tab, setTab] = useState<'look' | 'perms' | 'members'>(role.isDefault ? 'perms' : 'look');
  const [name, setName] = useState(role.name);
  const [confirmDel, setConfirmDel] = useState(false);
  useEffect(() => setName(role.name), [role.id, role.name]);
  const setPerm = (k: keyof Perms, v: boolean | number) => apply(api.adminUpdateRole(role.id, { perms: { [k]: v } }));
  const members = users.filter((u) => u.roles.includes(role.id));
  const others = users.filter((u) => !u.roles.includes(role.id));
  const mine = me.perms;
  return (
    <div className="settings">
      <button className="link back" onClick={onBack}>
        ← Ruoli
      </button>
      <h2 className="row">
        <span className="role-dot big" style={{ background: role.color ?? '#99a' }} /> {role.isDefault ? '@everyone' : role.name}
      </h2>
      {!canEdit && <p className="warn small">Questo ruolo è sopra il tuo: puoi solo guardarlo.</p>}
      <div className="tabs">
        {!role.isDefault && (
          <button className={tab === 'look' ? 'active' : ''} onClick={() => setTab('look')}>
            Aspetto
          </button>
        )}
        <button className={tab === 'perms' ? 'active' : ''} onClick={() => setTab('perms')}>
          Permessi
        </button>
        {!role.isDefault && (
          <button className={tab === 'members' ? 'active' : ''} onClick={() => setTab('members')}>
            Membri ({members.length})
          </button>
        )}
      </div>
      {show}
      {tab === 'look' && (
        <fieldset disabled={!canEdit} className="plain">
          <label className="field">
            <span>Nome del ruolo</span>
            <div className="row">
              <input value={name} maxLength={32} onChange={(e) => setName(e.target.value)} />
              <button className="primary" disabled={!name.trim() || name === role.name} onClick={() => apply(api.adminUpdateRole(role.id, { name: name.trim() }))}>
                Salva
              </button>
            </div>
          </label>
          <div className="field">
            <span>Colore del nome</span>
            <div className="swatches">
              <button className={`swatch none ${!role.color ? 'on' : ''}`} title="Nessun colore" onClick={() => apply(api.adminUpdateRole(role.id, { color: null }))}>
                <Slash size={14} />
              </button>
              {COLORS.map((c) => (
                <button key={c} className={`swatch ${role.color === c ? 'on' : ''}`} style={{ background: c }} title={c} onClick={() => apply(api.adminUpdateRole(role.id, { color: c }))} />
              ))}
              <input type="color" value={role.color ?? '#99aabb'} onChange={(e) => apply(api.adminUpdateRole(role.id, { color: e.target.value }))} title="Altro colore" />
            </div>
          </div>
          <Switch
            label="Mostra separato nell'elenco dei membri"
            checked={role.hoist}
            onChange={(v) => apply(api.adminUpdateRole(role.id, { hoist: v }))}
            hint="Chi ha questo ruolo compare in un gruppo suo a destra."
          />
          <div className="danger-zone">
            {confirmDel ? (
              <>
                <span className="small">Eliminare il ruolo «{role.name}»? Chi lo ha lo perde.</span>
                <button className="danger" onClick={() => (apply(api.adminDeleteRole(role.id)), onBack())}>
                  Elimina
                </button>
                <button onClick={() => setConfirmDel(false)}>No</button>
              </>
            ) : (
              <button className="danger-outline" onClick={() => setConfirmDel(true)}>
                <Trash2 size={14} /> Elimina ruolo
              </button>
            )}
          </div>
        </fieldset>
      )}
      {tab === 'perms' &&
        SECTIONS.map((sec) => (
          <section key={sec} className="perm-section">
            <h4>{sec}</h4>
            {PERM_INFO.filter((p) => p.section === sec && !(role.isDefault && p.key === 'admin')).map((info) =>
              info.kind === 'bool' ? (
                <Switch
                  key={info.key}
                  label={info.label}
                  hint={info.hint}
                  checked={!!role.perms[info.key]}
                  disabled={!canEdit || (!mine.admin && !me.isOwner && !mine[info.key])}
                  onChange={(v) => setPerm(info.key, v)}
                />
              ) : (
                <label key={info.key} className="perm-num">
                  <span className="grow">
                    {info.label}
                    <span className="dim small block">{info.hint}</span>
                  </span>
                  <input
                    type="number"
                    min={info.min}
                    max={info.max}
                    disabled={!canEdit}
                    defaultValue={role.perms[info.key] as number}
                    key={`${role.id}-${String(role.perms[info.key])}`}
                    onBlur={(e) => {
                      const n = Math.round(Number(e.target.value));
                      if (Number.isFinite(n) && n !== role.perms[info.key]) setPerm(info.key, Math.max(info.min ?? 0, Math.min(info.max ?? 1e6, n)));
                    }}
                  />
                  {info.unit && <span className="dim small">{info.unit}</span>}
                </label>
              ),
            )}
          </section>
        ))}
      {tab === 'members' && (
        <>
          {canEdit && others.length > 0 && (
            <div className="row">
              <select
                value=""
                onChange={(e) => {
                  const u = users.find((x) => x.id === e.target.value);
                  if (u) void api.adminUpdateUser(u.id, { roles: [...u.roles, role.id] }).catch((x) => setErr(errText(x)));
                }}
              >
                <option value="">Aggiungi un membro…</option>
                {others.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.displayName} (@{u.username})
                  </option>
                ))}
              </select>
            </div>
          )}
          <ul className="list">
            {members.map((u) => (
              <li key={u.id}>
                <Avatar name={u.displayName} userId={u.id} size={28} />
                <span className="grow">
                  {u.displayName} <span className="dim small">@{u.username}</span>
                </span>
                {canEdit && (
                  <button className="icon" title="Togli il ruolo" onClick={() => void api.adminUpdateUser(u.id, { roles: u.roles.filter((x) => x !== role.id) }).catch((x) => setErr(errText(x)))}>
                    <X size={16} />
                  </button>
                )}
              </li>
            ))}
            {members.length === 0 && <li className="dim small">Nessuno ha questo ruolo.</li>}
          </ul>
        </>
      )}
    </div>
  );
}

/** interruttore con descrizione apribile (i testi lunghi restano chiusi) */
export function Switch({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const long = !!hint && hint.length > 70;
  return (
    <div className={`switch-row ${disabled ? 'disabled' : ''}`}>
      <div className="switch-main">
        <span className="grow">
          <span>{label}</span>
          {hint && !long && <span className="dim small block">{hint}</span>}
          {hint && long && (
            <button className="link tiny" onClick={() => setOpen((o) => !o)}>
              {open ? 'meno' : 'cos’è?'}
            </button>
          )}
        </span>
        <label className="toggle-only">
          <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
          <span className="switch" aria-hidden />
        </label>
      </div>
      {long && open && <p className="dim small switch-hint">{hint}</p>}
    </div>
  );
}

// ── canali ───────────────────────────────────────────────────────────────────
export function ChannelsSettings({ initial }: { initial?: string }) {
  const channels = useApp((s) => s.channels);
  const set = useApp((s) => s.set);
  const [sel, setSel] = useState<string | null>(initial ?? null);
  const [name, setName] = useState('');
  const { setErr, show } = useErr();
  const act = (p: Promise<typeof channels>) => void p.then((c) => set({ channels: c })).catch((e) => setErr(errText(e)));
  const cur = channels.find((c) => c.id === sel);
  if (cur) return <ChannelEditor key={cur.id} id={cur.id} onBack={() => setSel(null)} />;
  return (
    <div className="settings">
      <h2>Canali</h2>
      {show}
      <ul className="list">
        {channels.map((c, i) => (
          <li key={c.id}>
            {c.icon ? <img className="ch-icon" src={`/avatars/${c.icon}`} alt="" width={24} height={24} /> : <span className="ch-icon-ph">🔊</span>}
            <button className="link grow left" onClick={() => setSel(c.id)}>
              {c.name}
              <span className="dim small block">
                {c.userLimit > 0 ? `${c.userLimit} posti` : 'posti illimitati'}
                {c.private ? ' · privato' : ''}
              </span>
            </button>
            <button className="icon" title="Su" disabled={i === 0} onClick={() => act(api.adminUpdateChannel(c.id, { move: 'up' }))}>
              <ArrowUp size={16} />
            </button>
            <button className="icon" title="Giù" disabled={i === channels.length - 1} onClick={() => act(api.adminUpdateChannel(c.id, { move: 'down' }))}>
              <ArrowDown size={16} />
            </button>
            <button className="icon" title="Modifica" onClick={() => setSel(c.id)}>
              <ChevronRight size={16} />
            </button>
          </li>
        ))}
      </ul>
      <div className="row">
        <input value={name} maxLength={32} onChange={(e) => setName(e.target.value)} placeholder="Nuovo canale vocale" onKeyDown={(e) => e.key === 'Enter' && name.trim().length >= 2 && (act(api.adminCreateChannel(name)), setName(''))} />
        <button className="primary" disabled={name.trim().length < 2} onClick={() => (act(api.adminCreateChannel(name)), setName(''))}>
          <Plus size={16} /> Crea canale
        </button>
      </div>
    </div>
  );
}

const CH_LABEL: Record<ChannelPermKey, string> = Object.fromEntries(PERM_INFO.filter((p) => (CHANNEL_PERMS as readonly string[]).includes(p.key)).map((p) => [p.key, p.label])) as Record<ChannelPermKey, string>;

function ChannelEditor({ id, onBack }: { id: string; onBack: () => void }) {
  const ch = useApp((s) => s.channels.find((c) => c.id === id))!;
  const roles = useApp((s) => s.roles);
  const users = useApp((s) => s.users);
  const set = useApp((s) => s.set);
  const [tab, setTab] = useState<'general' | 'perms'>('general');
  const [name, setName] = useState(ch.name);
  const [limit, setLimit] = useState(ch.userLimit);
  const [confirmDel, setConfirmDel] = useState(false);
  const [ovs, setOvs] = useState<ChannelOverride[] | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const { setErr, show } = useErr();
  const act = (p: Promise<import('@brusio/shared').Channel[]>) => void p.then((c) => set({ channels: c })).catch((e) => setErr(errText(e)));
  useEffect(() => {
    if (tab === 'perms' && !ovs) void api.adminOverrides(id).then(setOvs).catch((e) => setErr(errText(e)));
  }, [tab, ovs, id, setErr]);
  const everyone = roles.find((r) => r.isDefault);
  const curTarget = target ?? (everyone ? `role:${everyone.id}` : null);
  const [kind, tid] = (curTarget ?? ':').split(':') as ['role' | 'user', string];
  const ov = ovs?.find((o) => o.kind === kind && o.id === tid) ?? { kind, id: tid, allow: [], deny: [] };
  const setState = (k: ChannelPermKey, v: 'allow' | 'deny' | 'inherit') => {
    const next: ChannelOverride = { ...ov, allow: ov.allow.filter((x) => x !== k), deny: ov.deny.filter((x) => x !== k) };
    if (v === 'allow') next.allow.push(k);
    if (v === 'deny') next.deny.push(k);
    void api
      .adminSetOverride(id, next)
      .then(setOvs)
      .catch((e) => setErr(errText(e)));
  };
  const targets = ovs ?? [];
  const label = (o: { kind: string; id: string }) =>
    o.kind === 'role' ? (roles.find((r) => r.id === o.id)?.isDefault ? '@everyone' : (roles.find((r) => r.id === o.id)?.name ?? '?')) : (users.find((u) => u.id === o.id)?.displayName ?? '?');
  return (
    <div className="settings">
      <button className="link back" onClick={onBack}>
        ← Canali
      </button>
      <h2>🔊 {ch.name}</h2>
      <div className="tabs">
        <button className={tab === 'general' ? 'active' : ''} onClick={() => setTab('general')}>
          Generale
        </button>
        <button className={tab === 'perms' ? 'active' : ''} onClick={() => setTab('perms')}>
          Permessi
        </button>
      </div>
      {show}
      {tab === 'general' ? (
        <>
          <label className="field">
            <span>Nome</span>
            <div className="row">
              <input value={name} maxLength={32} onChange={(e) => setName(e.target.value)} />
              <button className="primary" disabled={name.trim().length < 2 || name === ch.name} onClick={() => act(api.adminUpdateChannel(id, { name }))}>
                Salva
              </button>
            </div>
          </label>
          <div className="field">
            <span>Immagine</span>
            <div className="row">
              {ch.icon ? <img className="ch-icon" src={`/avatars/${ch.icon}`} alt="" width={40} height={40} /> : <span className="dim small">nessuna</span>}
              <ImageButton title="Immagine del canale" label={ch.icon ? 'Cambia' : 'Scegli'} onError={setErr} onPick={(img) => api.adminChannelIcon(id, img).then((c) => set({ channels: c }))} />
              {ch.icon && (
                <button className="link small" onClick={() => act(api.adminClearChannelIcon(id))}>
                  togli
                </button>
              )}
            </div>
          </div>
          <label className="field">
            <span>Limite di persone: {limit === 0 ? 'nessuno' : limit}</span>
            <input type="range" min={0} max={30} value={limit} onChange={(e) => setLimit(Number(e.target.value))} onMouseUp={() => limit !== ch.userLimit && act(api.adminUpdateChannel(id, { userLimit: limit }))} onTouchEnd={() => limit !== ch.userLimit && act(api.adminUpdateChannel(id, { userLimit: limit }))} />
          </label>
          <p className="dim small">Chi può spostare i membri entra anche se il canale è pieno.</p>
          <div className="danger-zone">
            {confirmDel ? (
              <>
                <span className="small">Eliminare «{ch.name}»?</span>
                <button className="danger" onClick={() => (act(api.adminDeleteChannel(id)), onBack())}>
                  Elimina
                </button>
                <button onClick={() => setConfirmDel(false)}>No</button>
              </>
            ) : (
              <button className="danger-outline" onClick={() => setConfirmDel(true)}>
                <Trash2 size={14} /> Elimina canale
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <p className="dim small">Eccezioni solo per questo canale: ✓ permetti, ✕ nega, / come da ruolo.</p>
          <More>
            Per rendere un canale privato: su <strong>@everyone</strong> metti ✕ a «Vedere i canali», poi ✓ al ruolo o alla persona che deve entrare. Le
            eccezioni della persona vincono su quelle dei ruoli. Gli amministratori le ignorano.
          </More>
          <div className="ov-layout">
            <div className="ov-targets">
              {targets.map((o) => (
                <button key={`${o.kind}:${o.id}`} className={curTarget === `${o.kind}:${o.id}` ? 'active' : ''} onClick={() => setTarget(`${o.kind}:${o.id}`)}>
                  {o.kind === 'user' ? '👤 ' : ''}
                  {label(o)}
                </button>
              ))}
              {everyone && !targets.some((o) => o.id === everyone.id) && (
                <button className={curTarget === `role:${everyone.id}` ? 'active' : ''} onClick={() => setTarget(`role:${everyone.id}`)}>
                  @everyone
                </button>
              )}
              <select value="" onChange={(e) => e.target.value && setTarget(e.target.value)} aria-label="Aggiungi ruolo o persona">
                <option value="">+ ruolo o persona</option>
                <optgroup label="Ruoli">
                  {roles
                    .filter((r) => !r.isDefault && !targets.some((o) => o.id === r.id))
                    .map((r) => (
                      <option key={r.id} value={`role:${r.id}`}>
                        {r.name}
                      </option>
                    ))}
                </optgroup>
                <optgroup label="Persone">
                  {users
                    .filter((u) => !targets.some((o) => o.id === u.id))
                    .map((u) => (
                      <option key={u.id} value={`user:${u.id}`}>
                        {u.displayName}
                      </option>
                    ))}
                </optgroup>
              </select>
            </div>
            <div className="ov-perms">
              <h4>{label({ kind, id: tid })}</h4>
              {CHANNEL_PERMS.map((k) => {
                const st = ov.allow.includes(k) ? 'allow' : ov.deny.includes(k) ? 'deny' : 'inherit';
                return (
                  <div key={k} className="ov-row">
                    <span className="grow">{CH_LABEL[k] ?? k}</span>
                    <span className="tri">
                      <button className={`deny ${st === 'deny' ? 'on' : ''}`} title="Nega" onClick={() => setState(k, 'deny')}>
                        <X size={14} />
                      </button>
                      <button className={`inherit ${st === 'inherit' ? 'on' : ''}`} title="Come da ruolo" onClick={() => setState(k, 'inherit')}>
                        <Slash size={12} />
                      </button>
                      <button className={`allow ${st === 'allow' ? 'on' : ''}`} title="Permetti" onClick={() => setState(k, 'allow')}>
                        <Check size={14} />
                      </button>
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ── membri ───────────────────────────────────────────────────────────────────
export function MembersSettings() {
  const me = useApp((s) => s.me)!;
  const roles = useApp((s) => s.roles);
  const [list, setList] = useState<AdminUser[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const { setErr, show } = useErr();
  const reload = () => void api.adminUsers().then(setList).catch((e) => setErr(errText(e)));
  useEffect(reload, []);
  const shown = list.filter((u) => !q.trim() || `${u.displayName} ${u.username}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="settings">
      <h2>Membri · {list.filter((u) => !u.disabled).length}</h2>
      <div className="row">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca un membro…" />
      </div>
      {show}
      <ul className="member-admin">
        {shown.map((u) => {
          const myRoles = roles.filter((r) => !r.isDefault && u.roles.includes(r.id));
          return (
            <li key={u.id} className={`${u.disabled ? 'disabled' : ''} ${open === u.id ? 'open' : ''}`}>
              <button className="ma-row" onClick={() => setOpen(open === u.id ? null : u.id)}>
                <Avatar name={u.displayName} userId={u.id} size={36} />
                <span className="ma-text">
                  <span className="ma-name">
                    {u.displayName}
                    {u.isOwner && ' 👑'}
                    {u.disabled && <span className="badge off">bloccato</span>}
                  </span>
                  <span className="ma-roles">
                    {myRoles.length ? (
                      myRoles.map((r) => (
                        <span key={r.id} className="role-chip">
                          <span className="role-dot" style={{ background: r.color ?? '#99a' }} />
                          {r.name}
                        </span>
                      ))
                    ) : (
                      <span className="dim small">nessun ruolo</span>
                    )}
                  </span>
                </span>
                <ChevronRight size={16} className="dim ma-chev" />
              </button>
              {open === u.id && <MemberManage u={u} isMe={u.id === me.id} reload={reload} setErr={setErr} />}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function MemberManage({ u, isMe, reload, setErr }: { u: AdminUser; isMe: boolean; reload: () => void; setErr: (s: string | null) => void }) {
  const me = useApp((s) => s.me)!;
  const roles = useApp((s) => s.roles);
  const [code, setCode] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [name, setName] = useState(u.displayName);
  const [username, setUsername] = useState(u.username);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const top = me.isOwner ? 1e9 : me.topPosition;
  const theirTop = u.isOwner ? 1e9 : Math.max(0, ...roles.filter((r) => u.roles.includes(r.id)).map((r) => r.position));
  const above = isMe || top > theirTop;
  const canUsers = me.perms.users && above;
  const act = (p: Promise<unknown>, ok?: string) =>
    void p
      .then(() => {
        setMsg(ok ?? null);
        reload();
      })
      .catch((e) => setErr(errText(e)))
      .finally(() => setConfirm(null));
  const ask = (key: string, label: string, run: () => void, danger = true) =>
    confirm === key ? (
      <span className="confirm-inline">
        <button className={danger ? 'danger' : 'primary'} onClick={run}>
          Conferma
        </button>
        <button onClick={() => setConfirm(null)}>No</button>
      </span>
    ) : (
      <button onClick={() => setConfirm(key)}>{label}</button>
    );
  const pinErr = pin ? pinProblem(pin) : null;
  if (!canUsers)
    return (
      <div className="ma-body">
        <p className="dim small">@{u.username} · visto {when(u.lastSeenAt)}</p>
        <p className="dim small">{u.isOwner ? 'È il proprietario del gruppo.' : 'Ha un ruolo uguale o più alto del tuo: non puoi gestirlo.'}</p>
      </div>
    );
  return (
    <div className="ma-body">
      <p className="dim small">
        @{u.username} · {u.passkeys ? `${u.passkeys} passkey` : 'nessuna passkey'} · {u.hasPin ? 'PIN impostato' : 'senza PIN'} · entrato {when(u.createdAt)} · visto{' '}
        {when(u.lastSeenAt)}
      </p>
      <div className="ma-sec">
        <h5>Ruoli</h5>
        <div className="role-picks">
          {assignableRoles().map((r) => {
            const has = u.roles.includes(r.id);
            return (
              <button key={r.id} className={`role-chip pick ${has ? 'on' : ''}`} onClick={() => act(api.adminUpdateUser(u.id, { roles: has ? u.roles.filter((x) => x !== r.id) : [...u.roles, r.id] }))}>
                <span className="role-dot" style={{ background: r.color ?? '#99a' }} />
                {r.name} {has && <Check size={12} />}
              </button>
            );
          })}
        </div>
      </div>
      <div className="ma-sec">
        <h5>Nomi</h5>
        <div className="row wrap">
          <input value={name} maxLength={32} onChange={(e) => setName(e.target.value)} aria-label="Nome visibile" />
          <button disabled={name.trim().length < 2 || name === u.displayName} onClick={() => act(api.adminUpdateUser(u.id, { displayName: name.trim() }), 'Nome cambiato.')}>
            Salva nome
          </button>
        </div>
        <div className="row wrap">
          <input value={username} maxLength={24} onChange={(e) => setUsername(e.target.value.toLowerCase())} aria-label="Nome utente" />
          <button disabled={username === u.username || !/^[a-z0-9._-]{2,24}$/.test(username)} onClick={() => act(api.adminSetUsername(u.id, username), 'Nome utente cambiato.')}>
            Salva nome utente
          </button>
        </div>
      </div>
      <div className="ma-sec">
        <h5>Accesso</h5>
        <div className="row wrap">
          <input value={pin} inputMode="numeric" maxLength={12} placeholder="Nuovo PIN (6-12 cifre)" onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} aria-label="Nuovo PIN" />
          <button disabled={!pin || !!pinErr} onClick={() => act(api.adminSetUserPin(u.id, pin).then(() => setPin('')), 'PIN impostato: diglielo tu.')}>
            Imposta PIN
          </button>
          {u.hasPin && ask('pin', 'Togli PIN', () => act(api.adminClearPin(u.id), 'PIN tolto.'))}
        </div>
        {pinErr && <p className="error small">{pinErr}</p>}
        <div className="row wrap">
          <button onClick={() => void api.adminUserCode(u.id).then((r) => setCode(r.code)).catch((e) => setErr(errText(e)))}>Codice d'accesso</button>
          {u.passkeys > 0 && ask('pk', `Togli le passkey (${u.passkeys})`, () => act(api.adminClearPasskeys(u.id), 'Passkey tolte.'))}
          {!isMe && ask('out', 'Scollega ovunque', () => act(api.adminLogoutUser(u.id), 'Scollegato da tutti i dispositivi.'))}
          {!isMe &&
            ask('reset', 'Reimposta l’accesso', () =>
              void api
                .adminResetUser(u.id)
                .then((r) => (setCode(r.code), setMsg('Accesso reimpostato: passkey, PIN e sessioni tolti.'), reload()))
                .catch((e) => setErr(errText(e)))
                .finally(() => setConfirm(null)),
            )}
        </div>
        <More label="Cosa fanno questi pulsanti">
          <strong>Codice d'accesso</strong>: un codice valido 24 ore, una volta sola, per entrare da un dispositivo nuovo. <strong>Togli le passkey</strong>: le
          passkey non si possono creare per conto di altri, solo togliere. <strong>Reimposta l'accesso</strong>: toglie passkey, PIN e sessioni e dà un codice
          nuovo, come un account appena creato.
        </More>
        {code && (
          <p className="code-box">
            Codice (24 h, una volta): <code>{code}</code>
            <button className="icon" title="Copia" onClick={() => void copy(code)}>
              <Copy size={14} />
            </button>
          </p>
        )}
      </div>
      {!isMe && (
        <div className="ma-sec">
          <h5>Account</h5>
          {ask('block', u.disabled ? 'Sblocca l’account' : 'Blocca l’account', () => act(api.adminUpdateUser(u.id, { disabled: !u.disabled })), !u.disabled)}
        </div>
      )}
      {msg && <p className="ok small">{msg}</p>}
    </div>
  );
}

// ── inviti ───────────────────────────────────────────────────────────────────
export function InvitesSettings() {
  const me = useApp((s) => s.me)!;
  const roles = useApp((s) => s.roles);
  const [list, setList] = useState<AdminInvite[]>([]);
  const assign = assignableRoles();
  const [roleId, setRoleId] = useState<string>(() => assign.find((r) => r.name === 'Amici')?.id ?? assign[assign.length - 1]?.id ?? '');
  const [kind, setKind] = useState<InviteKind>('personale');
  const [hours, setHours] = useState(72);
  const [uses, setUses] = useState(15);
  const [note, setNote] = useState('');
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [copied, setCopied] = useState(false);
  const { setErr, show } = useErr();
  const reload = () => void api.adminInvites().then(setList).catch((e) => setErr(errText(e)));
  useEffect(reload, []);
  async function create() {
    setErr(null);
    try {
      const inv = await api.adminCreateInvite(kind, hours, kind === 'gruppo' ? uses : 1, note, me.perms.users && roleId ? roleId : null);
      setCreated(inv);
      setCopied(await copy(inv.url));
      setNote('');
      reload();
    } catch (e) {
      setErr(errText(e));
    }
  }
  const status = (i: AdminInvite) => (i.revoked ? 'annullato' : i.uses >= i.maxUses ? 'completo' : i.expiresAt < Date.now() ? 'scaduto' : 'attivo');
  return (
    <div className="settings">
      <h2>Inviti</h2>
      <div className="segmented" role="radiogroup" aria-label="Tipo di invito">
        <button className={kind === 'personale' ? 'active' : ''} onClick={() => (setKind('personale'), setHours(72))}>
          👤 Personale
        </button>
        <button className={kind === 'gruppo' ? 'active' : ''} onClick={() => (setKind('gruppo'), setHours(168))}>
          👥 Gruppo
        </button>
      </div>
      <p className="dim small">{kind === 'personale' ? 'Per una sola persona.' : 'Un link per tutta la compagnia: ognuno crea il suo account.'}</p>
      <div className="invite-form">
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={kind === 'gruppo' ? 'Nome del gruppo (facoltativo)' : 'Per chi (facoltativo)'} maxLength={60} />
        <select value={hours} onChange={(e) => setHours(Number(e.target.value))} aria-label="Scadenza">
          <option value={24}>scade fra 1 giorno</option>
          <option value={72}>scade fra 3 giorni</option>
          <option value={168}>scade fra 7 giorni</option>
          <option value={720}>scade fra 30 giorni</option>
        </select>
        {kind === 'gruppo' && (
          <select value={uses} onChange={(e) => setUses(Number(e.target.value))} aria-label="Quante persone">
            {[5, 10, 15, 20].map((n) => (
              <option key={n} value={n}>
                fino a {n} persone
              </option>
            ))}
          </select>
        )}
        {me.perms.users && assign.length > 0 && (
          <select value={roleId} onChange={(e) => setRoleId(e.target.value)} aria-label="Ruolo di chi entra">
            {assign.map((r) => (
              <option key={r.id} value={r.id}>
                ruolo: {r.name}
              </option>
            ))}
          </select>
        )}
        <button className="primary" onClick={() => void create()}>
          Crea link
        </button>
      </div>
      {show}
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
      {list.length > 0 && <h3>Link creati</h3>}
      <ul className="list">
        {list.map((i) => {
          const st = status(i);
          const role = roles.find((r) => r.id === i.roleId);
          return (
            <li key={i.id} className={st === 'attivo' ? '' : 'disabled'}>
              <span>{i.kind === 'gruppo' ? '👥' : '👤'}</span>
              <span className="grow">
                {i.note ?? (i.kind === 'gruppo' ? 'Invito di gruppo' : 'Invito personale')}
                <span className="dim small block">
                  {st}
                  {role && ` · ${role.name}`}
                  {i.kind === 'gruppo' && ` · ${i.uses}/${i.maxUses}`}
                  {st === 'attivo' && ` · scade ${when(i.expiresAt)}`}
                  {i.joined.length > 0 && ` · entrati: ${i.joined.join(', ')}`}
                </span>
              </span>
              {st === 'attivo' && <button onClick={() => void api.adminRevokeInvite(i.id).then(reload)}>Annulla</button>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
