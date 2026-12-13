import type { AdminInvite, AdminUser, Channel, ChannelOverride, CreatedInvite, InviteInfo, Me, PasskeyInfo, PublicUser, Sound, TokenResponse, Perms, GroupInfo, RoleInfo, UserStatus } from '@brusio/shared';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public userMessage?: string,
    public retryAfterMs?: number,
  ) {
    super(userMessage ?? code);
  }
  /** per 409 gia_connesso: canale in cui sono collegato dall'altro dispositivo */
  channelId?: string;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string; retryAfterMs?: number; channelId?: string };
    const e = new ApiError(res.status, j.error ?? `http_${res.status}`, j.message, j.retryAfterMs);
    e.channelId = j.channelId;
    throw e;
  }
  return (await res.json()) as T;
}

type Json = Record<string, unknown>;

/** carica un'immagine (già ritagliata nel browser) con PUT */
async function uploadImage<T>(url: string, image: Blob): Promise<T> {
  const res = await fetch(url, { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': image.type || 'image/png' }, body: image });
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new ApiError(res.status, j.error ?? `http_${res.status}`, j.message ?? (res.status === 413 ? 'Immagine troppo grande (max 8 MB)' : undefined));
  }
  return (await res.json()) as T;
}

/** id di questo dispositivo/browser (stesso id = stesso dispositivo: niente domanda «usa questo») */
export function deviceId(): string {
  const k = 'brusio.device';
  let id = localStorage.getItem(k);
  if (!id) {
    id = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    localStorage.setItem(k, id);
  }
  return id;
}

export const api = {
  // passkey e inviti (fase 4)
  invite: (token: string) => call<InviteInfo>('GET', `/api/invites/${encodeURIComponent(token)}`),
  inviteOptions: (token: string, displayName: string) =>
    call<{ flowId: string; options: Json }>('POST', `/api/invites/${encodeURIComponent(token)}/passkey/options`, { displayName }),
  inviteVerify: (token: string, flowId: string, response: unknown) =>
    call<Me>('POST', `/api/invites/${encodeURIComponent(token)}/passkey/verify`, { flowId, response }),
  inviteAccept: (token: string, displayName: string) =>
    call<Me>('POST', `/api/invites/${encodeURIComponent(token)}/accept`, { displayName }),
  loginOptions: () => call<{ flowId: string; options: Json }>('POST', '/api/auth/passkey/options'),
  loginVerify: (flowId: string, response: unknown) => call<Me>('POST', '/api/auth/passkey/verify', { flowId, response }),
  myPasskeys: () => call<PasskeyInfo[]>('GET', '/api/me/passkeys'),
  addPasskeyOptions: () => call<{ flowId: string; options: Json }>('POST', '/api/me/passkeys/options'),
  addPasskeyVerify: (flowId: string, response: unknown) => call<{ ok: true }>('POST', '/api/me/passkeys/verify', { flowId, response }),
  deletePasskey: (id: string) => call<{ ok: true }>('DELETE', `/api/me/passkeys/${encodeURIComponent(id)}`),
  nicknames: () => call<Record<string, string>>('GET', '/api/me/nicknames'),
  setNickname: (userId: string, nickname: string) =>
    call<{ ok: true; nickname: string | null }>('PUT', `/api/me/nicknames/${encodeURIComponent(userId)}`, { nickname }),
  setProfile: (p: { displayName?: string; bio?: string | null; pronouns?: string | null; bannerColor?: string | null }) =>
    call<Me>('PUT', '/api/me/profile', p),
  setStatus: (p: { status?: UserStatus; customStatus?: string | null; customEmoji?: string | null }) => call<Me>('PUT', '/api/me/status', p),
  setIdle: (idle: boolean) => call<{ ok: true }>('POST', '/api/me/idle', { idle }).catch(() => undefined),
  roles: () => call<RoleInfo[]>('GET', '/api/roles'),
  setChannelStatus: (channelId: string, status: string | null) => call<{ ok: true }>('PUT', `/api/channels/${channelId}/status`, { status }),
  // admin
  adminInvites: () => call<AdminInvite[]>('GET', '/api/admin/invites'),
  adminCreateInvite: (kind: 'personale' | 'gruppo', hours: number, maxUses: number, note: string, roleId: string | null) =>
    call<CreatedInvite>('POST', '/api/admin/invites', { kind, hours, maxUses, note, roleId }),
  adminRevokeInvite: (id: string) => call<{ ok: true }>('DELETE', `/api/admin/invites/${id}`),
  adminUsers: () => call<AdminUser[]>('GET', '/api/admin/users'),
  adminUserCode: (id: string) => call<{ code: string }>('POST', `/api/admin/users/${id}/code`),
  adminUpdateUser: (id: string, patch: { roles?: string[]; disabled?: boolean; displayName?: string }) =>
    call<{ ok: true }>('PUT', `/api/admin/users/${id}`, patch),
  adminClearPin: (id: string) => call<{ ok: true }>('DELETE', `/api/admin/users/${id}/pin`),
  adminSetUserPin: (id: string, pin: string) => call<{ ok: true }>('PUT', `/api/admin/users/${id}/pin`, { pin }),
  adminClearPasskeys: (id: string) => call<{ ok: true; removed: number }>('DELETE', `/api/admin/users/${id}/passkeys`),
  adminLogoutUser: (id: string) => call<{ ok: true; removed: number }>('DELETE', `/api/admin/users/${id}/sessions`),
  adminResetUser: (id: string) => call<{ code: string }>('POST', `/api/admin/users/${id}/reset`),
  adminSetUsername: (id: string, username: string) => call<{ ok: true }>('PUT', `/api/admin/users/${id}/username`, { username }),
  // ruoli e permessi
  adminCreateRole: (name: string) => call<RoleInfo[]>('POST', '/api/admin/roles', { name }),
  adminUpdateRole: (id: string, patch: { name?: string; color?: string | null; hoist?: boolean; perms?: Partial<Perms>; move?: 'up' | 'down' }) =>
    call<RoleInfo[]>('PUT', `/api/admin/roles/${id}`, patch),
  adminDeleteRole: (id: string) => call<RoleInfo[]>('DELETE', `/api/admin/roles/${id}`),
  adminOverrides: (channelId: string) => call<ChannelOverride[]>('GET', `/api/admin/channels/${channelId}/overrides`),
  adminSetOverride: (channelId: string, o: ChannelOverride) => call<ChannelOverride[]>('PUT', `/api/admin/channels/${channelId}/overrides`, o),
  // moderazione in voce
  modMove: (userId: string, channelId: string) => call<{ ok: true }>('POST', `/api/mod/users/${userId}/move`, { channelId }),
  modKick: (userId: string) => call<{ ok: true }>('POST', `/api/mod/users/${userId}/kick`),
  modSilence: (userId: string, on: boolean) => call<{ ok: true; silenced: boolean }>('POST', `/api/mod/users/${userId}/silence`, { on }),
  modDeafen: (userId: string, on: boolean) => call<{ ok: true; deafened: boolean }>('POST', `/api/mod/users/${userId}/deafen`, { on }),
  // PIN
  loginWithPin: (username: string, pin: string) => call<Me>('POST', '/api/auth/pin', { username, pin }),
  setPin: (pin: string) => call<Me>('PUT', '/api/me/pin', { pin }),
  clearPin: () => call<Me>('DELETE', '/api/me/pin'),
  inviteWithPin: (token: string, displayName: string, pin: string) =>
    call<Me>('POST', `/api/invites/${encodeURIComponent(token)}/pin`, { displayName, pin }),
  adminCreateChannel: (name: string) => call<Channel[]>('POST', '/api/admin/channels', { name }),
  adminUpdateChannel: (id: string, patch: { name?: string; move?: 'up' | 'down'; userLimit?: number }) =>
    call<Channel[]>('PUT', `/api/admin/channels/${id}`, patch),
  adminDeleteChannel: (id: string) => call<Channel[]>('DELETE', `/api/admin/channels/${id}`),

  me: () => call<Me>('GET', '/api/me'),
  loginWithCode: (code: string) => call<Me>('POST', '/api/auth/code', { code }),
  logout: () => call<{ ok: true }>('POST', '/api/auth/logout'),
  channels: () => call<Channel[]>('GET', '/api/channels'),
  group: () => call<GroupInfo>('GET', '/api/group'),
  adminSetGroupName: (name: string) => call<GroupInfo>('PUT', '/api/admin/group', { name }),
  adminSetGroup: (p: { name?: string; afkChannelId?: string | null; afkTimeoutMin?: number }) => call<GroupInfo>('PUT', '/api/admin/group', p),
  adminGroupIcon: (img: Blob) => uploadImage<GroupInfo>('/api/admin/group/icon', img),
  adminClearGroupIcon: () => call<GroupInfo>('DELETE', '/api/admin/group/icon'),
  adminChannelIcon: (id: string, img: Blob) => uploadImage<Channel[]>(`/api/admin/channels/${id}/icon`, img),
  adminClearChannelIcon: (id: string) => call<Channel[]>('DELETE', `/api/admin/channels/${id}/icon`),
  diag: (msg: string) => call<{ ok: boolean }>('POST', '/api/diag', { msg }).catch(() => undefined),
  token: (channelId: string, deviceId: string, takeover = false) =>
    call<TokenResponse>('POST', `/api/channels/${encodeURIComponent(channelId)}/token`, { deviceId, takeover }),
  viewerToken: (channelId: string) => call<TokenResponse>('POST', `/api/channels/${encodeURIComponent(channelId)}/viewer`, { deviceId: deviceId() }),
  sounds: () => call<Sound[]>('GET', '/api/sounds'),
  users: () => call<PublicUser[]>('GET', '/api/users'),
  deleteSound: (id: string) => call<{ ok: true }>('DELETE', `/api/sounds/${encodeURIComponent(id)}`),
  updateSound: (id: string, p: { name?: string; emoji?: string | null; volume?: number }) => call<Sound>('PUT', `/api/sounds/${encodeURIComponent(id)}`, p),
  setMySounds: (p: { entrySoundId?: string | null; exitSoundId?: string | null }) => call<{ ok: true }>('PUT', '/api/me/sounds', p),
  play: (channelId: string, soundId: string) =>
    call<{ ok: true; cooldownMs: number }>('POST', `/api/channels/${encodeURIComponent(channelId)}/play`, { soundId }),
  async uploadAvatar(image: Blob): Promise<{ avatar: string }> {
    const res = await fetch('/api/me/avatar', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': image.type || 'image/png' },
      body: image,
    });
    if (!res.ok) {
      const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new ApiError(res.status, j.error ?? `http_${res.status}`, j.message ?? (res.status === 413 ? 'Immagine troppo grande (max 8 MB)' : undefined));
    }
    return (await res.json()) as { avatar: string };
  },
  deleteAvatar: () => call<{ ok: true }>('DELETE', '/api/me/avatar'),
  /** carica un suono nuovo; con `id` sostituisce l'audio (e nome/emoji) di uno esistente */
  async uploadSound(file: File, name: string, emoji: string, volume: number, id?: string): Promise<Sound> {
    const q = new URLSearchParams({ name, emoji, volume: String(volume) });
    const res = await fetch(id ? `/api/sounds/${encodeURIComponent(id)}/audio?${q}` : `/api/sounds?${q}`, {
      method: id ? 'PUT' : 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': file.type && /^(audio|video)\//.test(file.type) ? file.type : 'application/octet-stream' },
      body: file,
    });
    if (!res.ok) {
      const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new ApiError(res.status, j.error ?? `http_${res.status}`, j.message ?? (res.status === 413 ? 'File troppo grande (max 1 MB)' : undefined));
    }
    return (await res.json()) as Sound;
  },
};
