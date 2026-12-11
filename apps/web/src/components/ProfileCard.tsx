// Scheda profilo (clic su una persona): banner, foto, stato, «su di me», ruoli, da quando c'è.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AvatarStatus, hue, STATUS_LABEL } from './Avatar';
import { useApp } from '../lib/store';
import { useName } from '../lib/names';
import { rolesOf } from '../lib/roles';

export function ProfileCard() {
  const profile = useApp((s) => s.profile);
  const set = useApp((s) => s.set);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    if (!profile || !ref.current) return setPos(null);
    const r = ref.current.getBoundingClientRect();
    setPos({
      x: Math.max(8, Math.min(profile.x, window.innerWidth - r.width - 8)),
      y: Math.max(8, Math.min(profile.y, window.innerHeight - r.height - 8)),
    });
  }, [profile]);
  useEffect(() => {
    if (!profile) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && set({ profile: null });
    const key = (e: KeyboardEvent) => e.key === 'Escape' && set({ profile: null });
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', key);
    };
  }, [profile, set]);
  if (!profile) return null;
  return (
    <div ref={ref} className="profile-card" style={{ left: pos?.x ?? profile.x, top: pos?.y ?? profile.y, visibility: pos ? 'visible' : 'hidden' }}>
      <ProfileBody userId={profile.userId} />
    </div>
  );
}

export function ProfileBody({ userId, preview }: { userId: string; preview?: { bio?: string | null; pronouns?: string | null; bannerColor?: string | null } }) {
  const user = useApp((s) => s.users.find((u) => u.id === userId));
  const roles = useApp((s) => s.roles);
  const me = useApp((s) => s.me);
  const status = useApp((s) => s.online[userId] ?? 'offline');
  const nick = useApp((s) => s.nicknames[userId]);
  const name = useName(userId, user?.displayName ?? '?');
  const set = useApp((s) => s.set);
  if (!user) return null;
  const bio = preview?.bio !== undefined ? preview.bio : user.bio;
  const pronouns = preview?.pronouns !== undefined ? preview.pronouns : user.pronouns;
  const banner = (preview?.bannerColor !== undefined ? preview.bannerColor : user.bannerColor) ?? hue(user.displayName);
  const myRoles = rolesOf(user.roles, roles);
  return (
    <>
      <div className="pc-banner" style={{ background: banner }} />
      <div className="pc-avatar">
        <AvatarStatus name={user.displayName} userId={user.id} size={80} ring="var(--bg-float)" />
      </div>
      <div className="pc-body">
        <div className="pc-name">{name}</div>
        <div className="pc-user">
          @{user.username}
          {pronouns && <span> · {pronouns}</span>}
        </div>
        {nick && <div className="pc-note small dim">Si chiama «{user.displayName}» (il soprannome lo vedi solo tu)</div>}
        {(user.customStatus || user.customEmoji) && (
          <div className="pc-status">
            {user.customEmoji} {user.customStatus}
          </div>
        )}
        <div className="pc-sep" />
        {bio && (
          <>
            <div className="pc-h">Su di me</div>
            <div className="pc-bio">{bio}</div>
          </>
        )}
        <div className="pc-h">Membro da</div>
        <div className="small">{new Date(user.createdAt).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' })}</div>
        <div className="pc-h">Stato</div>
        <div className="small">{STATUS_LABEL[status]}</div>
        {(myRoles.length > 0 || user.isOwner) && (
          <>
            <div className="pc-h">Ruoli</div>
            <div className="pc-roles">
              {user.isOwner && <span className="role-chip">👑 Proprietario</span>}
              {myRoles.map((r) => (
                <span key={r.id} className="role-chip">
                  <span className="role-dot" style={{ background: r.color ?? '#99a' }} />
                  {r.name}
                </span>
              ))}
            </div>
          </>
        )}
        {!preview && me?.id === userId && (
          <button className="pc-edit" onClick={() => set({ profile: null, settingsOpen: true, settingsSection: 'profile' })}>
            Modifica profilo
          </button>
        )}
      </div>
    </>
  );
}
