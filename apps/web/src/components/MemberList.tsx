// Elenco dei membri a destra: online divisi per ruolo (quelli «mostrati separatamente»), poi offline.
import type { PublicUser, RoleInfo } from '@brusio/shared';
import { useApp } from '../lib/store';
import { AvatarStatus } from './Avatar';
import { Name } from './Name';
import { nameColor } from '../lib/roles';
import { Volume2 } from 'lucide-react';

export function MemberList() {
  const users = useApp((s) => s.users);
  const roles = useApp((s) => s.roles);
  const online = useApp((s) => s.online);
  const presence = useApp((s) => s.presence);
  const channels = useApp((s) => s.channels);
  const nicknames = useApp((s) => s.nicknames);
  const sortName = (a: PublicUser, b: PublicUser) => (nicknames[a.id] ?? a.displayName).localeCompare(nicknames[b.id] ?? b.displayName, 'it');
  const hoisted = roles.filter((r) => r.hoist && !r.isDefault);
  const groups: { title: string; list: PublicUser[]; role?: RoleInfo }[] = [];
  const placed = new Set<string>();
  for (const r of hoisted) {
    const list = users.filter((u) => online[u.id] && !placed.has(u.id) && u.roles.includes(r.id)).sort(sortName);
    list.forEach((u) => placed.add(u.id));
    if (list.length) groups.push({ title: r.name, list, role: r });
  }
  const rest = users.filter((u) => online[u.id] && !placed.has(u.id)).sort(sortName);
  if (rest.length) groups.push({ title: 'Online', list: rest });
  const off = users.filter((u) => !online[u.id]).sort(sortName);
  if (off.length) groups.push({ title: 'Offline', list: off });
  const inVoice = (id: string) => {
    for (const [ch, l] of Object.entries(presence)) if (l.some((m) => m.userId === id)) return channels.find((c) => c.id === ch)?.name;
    return undefined;
  };

  return (
    <aside className="member-list" aria-label="Membri">
      {groups.map((g) => (
        <section key={g.title}>
          <h4>
            {g.title} — {g.list.length}
          </h4>
          {g.list.map((u) => {
            const voice = inVoice(u.id);
            const offline = !online[u.id];
            return (
              <button
                key={u.id}
                className={`member ${offline ? 'offline' : ''}`}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  useApp.getState().set({ profile: { userId: u.id, x: r.left - 350, y: r.top } });
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  useApp.getState().set({ menu: { kind: 'user', userId: u.id, x: e.clientX, y: e.clientY } });
                }}
              >
                <AvatarStatus name={u.displayName} userId={u.id} size={32} ring="var(--bg-side)" />
                <span className="member-text">
                  <Name className="member-name" userId={u.id} fallback={u.displayName} style={{ color: nameColor(u.roles, roles) }} />
                  {voice ? (
                    <span className="member-sub">
                      <Volume2 size={11} /> {voice}
                    </span>
                  ) : (u.customStatus || u.customEmoji) && !offline ? (
                    <span className="member-sub">
                      {u.customEmoji} {u.customStatus}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </section>
      ))}
    </aside>
  );
}
