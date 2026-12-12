// Menu col tasto destro (o clic) su una persona o un canale, come su Discord.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronRight } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { setNickname } from '../lib/names';
import { useApp, useSettings } from '../lib/store';
import { applyAllVolumes, join } from '../lib/voice';
import { assignableRoles, canIn, channelOfUser, iOutrank } from '../lib/roles';
import { canMuteOthers } from '../lib/sounds';

export function ContextMenu() {
  const menu = useApp((s) => s.menu);
  const set = useApp((s) => s.set);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!menu || !el) return setPos(null);
    const place = () => {
      const r = el.getBoundingClientRect();
      const x = Math.min(menu.x, window.innerWidth - r.width - 8);
      const y = Math.min(menu.y, window.innerHeight - r.height - 8);
      setPos({ x: Math.max(8, x), y: Math.max(8, y) });
    };
    place();
    // se il menu cresce (soprannome, sottomenu sul telefono) resta dentro lo schermo
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof MouseEvent && ref.current?.contains(e.target as Node)) return;
      set({ menu: null });
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && set({ menu: null });
    window.addEventListener('mousedown', close);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', key);
    };
  }, [menu, set]);

  if (!menu) return null;
  return (
    <div
      ref={ref}
      className="ctx-menu"
      style={{ left: pos?.x ?? menu.x, top: pos?.y ?? menu.y, visibility: pos ? 'visible' : 'hidden' }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu.kind === 'user' ? <UserMenu userId={menu.userId} /> : <ChannelMenu channelId={menu.channelId} />}
    </div>
  );
}

const close = () => useApp.getState().set({ menu: null });

/** sottomenu: a destra se c'è posto, altrimenti a sinistra; se non sta da nessuna parte, sotto la voce */
function SubMenu({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ side: 'right' | 'left' | 'inline'; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const item = el?.parentElement;
    const menu = item?.closest('.ctx-menu');
    if (!el || !item || !menu) return;
    const m = menu.getBoundingClientRect();
    const i = item.getBoundingClientRect();
    const w = el.offsetWidth + 12;
    const side = window.innerWidth <= 760 ? 'inline' : m.right + w <= window.innerWidth ? 'right' : m.left - w >= 0 ? 'left' : 'inline';
    // se in basso non c'è posto, sale quanto basta
    const top = Math.max(8 - i.top, Math.min(-6, window.innerHeight - 8 - el.offsetHeight - i.top));
    setPlace({ side, top });
  }, []);
  const side = place?.side ?? 'right';
  return (
    <div
      ref={ref}
      className={`ctx-menu ctx-sub ${side}`}
      style={{ top: side === 'inline' ? undefined : (place?.top ?? -6), visibility: place ? undefined : 'hidden' }}
      // un clic su una voce del sottomenu non deve richiudere il sottomenu
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  );
}

function Item({ children, onClick, danger, disabled, checked, sub }: { children: ReactNode; onClick?: () => void; danger?: boolean; disabled?: boolean; checked?: boolean; sub?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const hover = useRef(false);
  return (
    <div
      className={`ctx-item ${danger ? 'danger' : ''} ${disabled ? 'disabled' : ''} ${sub ? 'has-sub' : ''} ${open ? 'open' : ''}`}
      onClick={() => !disabled && (sub ? setOpen((o) => (hover.current ? true : !o)) : onClick?.())}
      // col mouse si apre passandoci sopra; col dito si apre e si chiude toccando
      onPointerEnter={(e) => {
        hover.current = e.pointerType === 'mouse';
        if (sub && hover.current) setOpen(true);
      }}
      onPointerLeave={(e) => sub && e.pointerType === 'mouse' && setOpen(false)}
      role="menuitem"
    >
      <span className="grow">{children}</span>
      {checked !== undefined && <span className={`ctx-check ${checked ? 'on' : ''}`}>{checked && <Check size={12} strokeWidth={3} />}</span>}
      {sub && <ChevronRight size={14} />}
      {sub && open && <SubMenu>{sub}</SubMenu>}
    </div>
  );
}
const Sep = () => <div className="ctx-sep" />;

function useRun() {
  const [msg, setMsg] = useState<string | null>(null);
  const run = (p: Promise<unknown>, ok?: string, keep = false) => {
    setMsg(null);
    p.then(() => (ok ? setMsg(ok) : !keep && close())).catch((e: unknown) => setMsg(e instanceof ApiError ? (e.userMessage ?? 'Non riuscito') : 'Non riuscito'));
  };
  return { msg, run };
}

function UserMenu({ userId }: { userId: string }) {
  const me = useApp((s) => s.me)!;
  const user = useApp((s) => s.users.find((u) => u.id === userId));
  const channels = useApp((s) => s.channels);
  const roles = useApp((s) => s.roles);
  const myChannel = useApp((s) => s.channelId);
  const part = useApp((s) => s.participants.find((p) => p.id === userId));
  const presence = useApp((s) => Object.values(s.presence).flat().find((m) => m.userId === userId));
  const st = useSettings((s) => s.settings);
  const patch = useSettings((s) => s.patch);
  const setUserVolume = useSettings((s) => s.setUserVolume);
  const nick = useApp((s) => s.nicknames[userId] ?? '');
  const [nickEdit, setNickEdit] = useState<string | null>(null);
  const { msg, run } = useRun();
  if (!user) return <div className="ctx-item disabled">Persona non trovata</div>;
  const isMe = userId === me.id;
  const where = channelOfUser(userId);
  const inMyChannel = !!myChannel && where === myChannel && !isMe;
  const outrank = iOutrank(userId);
  const silenced = part?.silenced ?? presence?.serverMuted ?? false;
  const sDeaf = part?.serverDeafened ?? presence?.serverDeafened ?? false;
  const vol = st.userVolumes[userId] ?? 1;
  const toggleList = (key: 'mutedUsers' | 'mutedSoundboardUsers' | 'mutedEntryUsers') => {
    const l = st[key];
    patch({ [key]: l.includes(userId) ? l.filter((x) => x !== userId) : [...l, userId] });
    applyAllVolumes();
  };
  const myRoles = assignableRoles();
  const set = useApp.getState().set;

  return (
    <>
      <Item onClick={() => set({ menu: null, profile: { userId, x: window.innerWidth / 2 - 170, y: 80 } })}>Profilo</Item>
      {isMe && (
        <Item onClick={() => set({ menu: null, settingsOpen: true, settingsSection: 'profile' })}>Modifica profilo</Item>
      )}
      {!isMe && (
        <>
          {nickEdit === null ? (
            <Item onClick={() => setNickEdit(nick)}>{nick ? 'Cambia soprannome' : 'Imposta soprannome'}</Item>
          ) : (
            <div className="ctx-field" onClick={(e) => e.stopPropagation()}>
              <span className="small dim">Soprannome (lo vedi solo tu)</span>
              <input
                autoFocus
                value={nickEdit}
                maxLength={32}
                placeholder={user.displayName}
                onChange={(e) => setNickEdit(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') run(setNickname(userId, nickEdit));
                  if (e.key === 'Escape') setNickEdit(null);
                }}
              />
              <div className="row">
                {nick && (
                  <button className="link small" onClick={() => run(setNickname(userId, ''))}>
                    togli
                  </button>
                )}
                <span className="spacer" />
                <button className="primary small-btn" onClick={() => run(setNickname(userId, nickEdit))}>
                  Salva
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {inMyChannel && (
        <>
          <Sep />
          <div className="ctx-field" onClick={(e) => e.stopPropagation()}>
            <span className="small dim">Volume utente · {Math.round(vol * 100)}%</span>
            <input
              type="range"
              min={0}
              max={2}
              step={0.05}
              value={vol}
              onChange={(e) => {
                setUserVolume(userId, Number(e.target.value));
                applyAllVolumes();
              }}
              onDoubleClick={() => (setUserVolume(userId, 1), applyAllVolumes())}
            />
          </div>
        </>
      )}
      {!isMe && (
        <>
          <Item checked={st.mutedUsers.includes(userId)} onClick={() => toggleList('mutedUsers')}>
            Silenzia (solo per te)
          </Item>
          {canMuteOthers() && (
            <>
              <Item checked={st.mutedSoundboardUsers.includes(userId)} onClick={() => toggleList('mutedSoundboardUsers')}>
                Silenzia la sua soundboard
              </Item>
              <Item checked={st.mutedEntryUsers.includes(userId)} onClick={() => toggleList('mutedEntryUsers')}>
                Silenzia il suo suono d'ingresso
              </Item>
            </>
          )}
        </>
      )}
      {where && outrank && (canIn(where, 'muteMembers') || canIn(where, 'deafenMembers') || canIn(where, 'moveMembers')) && (
        <>
          <Sep />
          {canIn(where, 'muteMembers') && (
            <Item danger checked={silenced} onClick={() => run(api.modSilence(userId, !silenced))}>
              Silenzia per tutti
            </Item>
          )}
          {canIn(where, 'deafenMembers') && (
            <Item danger checked={sDeaf} onClick={() => run(api.modDeafen(userId, !sDeaf))}>
              Disattiva il suo audio
            </Item>
          )}
          {canIn(where, 'moveMembers') && (
            <>
              <Item
                sub={channels
                  .filter((c) => c.id !== where && c.perms.join)
                  .map((c) => (
                    <Item key={c.id} onClick={() => run(api.modMove(userId, c.id))}>
                      {c.name}
                    </Item>
                  ))}
              >
                Sposta in
              </Item>
              <Item danger onClick={() => run(api.modKick(userId))}>
                Scollega
              </Item>
            </>
          )}
        </>
      )}
      {me.perms.users && (outrank || isMe) && myRoles.length > 0 && (
        <>
          <Sep />
          <Item
            sub={myRoles.map((r) => {
              const has = user.roles.includes(r.id);
              return (
                <Item
                  key={r.id}
                  checked={has}
                  onClick={() => run(api.adminUpdateUser(userId, { roles: has ? user.roles.filter((x) => x !== r.id) : [...user.roles, r.id] }), undefined, true)}
                >
                  <span className="role-dot" style={{ background: r.color ?? '#99a' }} /> {r.name}
                </Item>
              );
            })}
          >
            Ruoli
          </Item>
          {!isMe && <Item onClick={() => set({ menu: null, settingsOpen: true, settingsSection: 'members' })}>Gestisci account</Item>}
        </>
      )}
      <Sep />
      <Item onClick={() => void navigator.clipboard.writeText(`@${user.username}`).finally(close)}>Copia nome utente</Item>
      {msg && <div className="ctx-msg small">{msg}</div>}
      {roles.length === 0 && null}
    </>
  );
}

function ChannelMenu({ channelId }: { channelId: string }) {
  const ch = useApp((s) => s.channels.find((c) => c.id === channelId));
  const me = useApp((s) => s.me)!;
  const here = useApp((s) => s.channelId === channelId);
  const [status, setStatus] = useState<string | null>(null);
  const { msg, run } = useRun();
  const set = useApp.getState().set;
  if (!ch) return null;
  return (
    <>
      {!here && ch.perms.join && (
        <>
          <Item onClick={() => (close(), void join(channelId))}>Entra</Item>
          {me.perms.entrySound && <Item onClick={() => (close(), void join(channelId, false, { silent: true }))}>Entra senza suono d'ingresso</Item>}
        </>
      )}
      {ch.perms.setStatus && (
        <>
          {status === null ? (
            <Item onClick={() => setStatus(ch.status ?? '')}>Imposta stato del canale</Item>
          ) : (
            <div className="ctx-field" onClick={(e) => e.stopPropagation()}>
              <span className="small dim">Stato del canale (es. «Partita a Valorant»)</span>
              <input
                autoFocus
                value={status}
                maxLength={60}
                onChange={(e) => setStatus(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && run(api.setChannelStatus(channelId, status || null))}
              />
              <div className="row">
                {ch.status && (
                  <button className="link small" onClick={() => run(api.setChannelStatus(channelId, null))}>
                    togli
                  </button>
                )}
                <span className="spacer" />
                <button className="primary small-btn" onClick={() => run(api.setChannelStatus(channelId, status || null))}>
                  Salva
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {me.perms.channels && <Item onClick={() => set({ menu: null, settingsOpen: true, settingsSection: `channel:${channelId}` })}>Modifica canale</Item>}
      {msg && <div className="ctx-msg small">{msg}</div>}
    </>
  );
}
