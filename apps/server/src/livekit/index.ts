import { AccessToken, DataPacket_Kind, RoomServiceClient, TrackSource, WebhookReceiver } from 'livekit-server-sdk';
import type { Channel, ChannelPerms, DataMessage, PresenceMap, PresenceMember } from '@brusio/shared';
import { ATTR_DEAFENED, ATTR_DEVICE, ATTR_SERVER_DEAF, ATTR_SILENCED, ATTR_WATCHING, DATA_TOPIC, VIEWER_SEP } from '@brusio/shared';
import { channelPerms, isPrivate } from '../perms.js';
import type { Me } from '@brusio/shared';
import { config } from '../config.js';
import { getDb } from '../db/index.js';

export const roomService = new RoomServiceClient(config.livekitApiUrl, config.livekitKey, config.livekitSecret);
export const webhookReceiver = new WebhookReceiver(config.livekitKey, config.livekitSecret);

/** Nome della stanza LiveKit di un canale */
export const roomName = (channelId: string) => `ch_${channelId}`;
const channelOf = (room: string) => (room.startsWith('ch_') ? room.slice(3) : null);

/** persone silenziate / con l'audio disattivato da un moderatore (valgono in tutti i canali, fino a che non le riattiva) */
export const silenced = new Set<string>();
export const serverDeafened = new Set<string>();

/** cosa può pubblicare in quel canale: voce se può parlare (e non è silenziato), video/schermo se ha «Video» */
function sourcesFor(userId: string, p: ChannelPerms): TrackSource[] {
  const out: TrackSource[] = [];
  if (p.speak && !silenced.has(userId)) out.push(TrackSource.MICROPHONE);
  if (p.share) out.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO, TrackSource.CAMERA);
  return out;
}
const serverAttrs = (userId: string) => ({
  [ATTR_SILENCED]: silenced.has(userId) ? '1' : '',
  [ATTR_SERVER_DEAF]: serverDeafened.has(userId) ? '1' : '',
});

export async function makeToken(me: Me, channelId: string, deviceId: string): Promise<string> {
  const p = channelPerms(me.id, channelId);
  const at = new AccessToken(config.livekitKey, config.livekitSecret, {
    identity: me.id,
    name: me.displayName,
    ttl: '6h',
    attributes: { [ATTR_DEVICE]: deviceId, ...serverAttrs(me.id) },
  });
  const sources = sourcesFor(me.id, p);
  at.addGrant({
    roomJoin: true,
    room: roomName(channelId),
    canPublish: sources.length > 0,
    // voce + video (schermo, audio del gioco, webcam), secondo i permessi del canale
    canPublishSources: sources,
    // audio disattivato da un moderatore: non riceve niente
    canSubscribe: !serverDeafened.has(me.id),
    // dati dai client: solo la segnalazione del collegamento diretto (topic brusio.p2p);
    // i messaggi dei suoni i client li accettano SOLO dal server
    canPublishData: true,
    // serve per gli attributi (deafen, ping, webcam…)
    canUpdateOwnMetadata: true,
  });
  return at.toJwt();
}

// ── spettatori: il secondo dispositivo di una persona che sta già parlando ──
// Partecipanti NASCOSTI: gli altri client non li vedono (niente persona in più, niente suoni), non pubblicano
// niente. Restano solo finché la stessa persona è in voce in quella stanza.
const viewerOwner = (identity: string) => (identity.includes(VIEWER_SEP) ? identity.slice(0, identity.indexOf(VIEWER_SEP)) : null);
const viewerGrant = (userId: string, channelId: string) => {
  const p = channelPerms(userId, channelId);
  return {
    canPublish: false,
    canPublishData: false,
    canSubscribe: p.view && p.watch && !serverDeafened.has(userId),
    hidden: true,
  };
};

export async function makeViewerToken(me: Me, channelId: string, deviceId: string): Promise<string> {
  const at = new AccessToken(config.livekitKey, config.livekitSecret, {
    identity: `${me.id}${VIEWER_SEP}${deviceId}`,
    name: me.displayName,
    ttl: '6h',
  });
  // l'attributo «sto guardando X» serve a dirlo a chi trasmette
  at.addGrant({ roomJoin: true, room: roomName(channelId), canUpdateOwnMetadata: true, ...viewerGrant(me.id, channelId) });
  return at.toJwt();
}

async function removeViewers(userId: string) {
  for (const r of await roomService.listRooms())
    if (channelOf(r.name))
      for (const p of await roomService.listParticipants(r.name))
        if (viewerOwner(p.identity) === userId) await roomService.removeParticipant(r.name, p.identity).catch(() => {});
}

/** spettatori rimasti senza il loro dispositivo principale: da quando */
const orphans = new Map<string, number>();
function dropOrphans(room: string, parts: { identity: string }[]) {
  for (const p of parts) {
    const owner = viewerOwner(p.identity);
    if (!owner) continue;
    const key = `${room}/${p.identity}`;
    if (parts.some((x) => x.identity === owner)) orphans.delete(key);
    else if (!orphans.has(key)) orphans.set(key, Date.now());
    // margine per chi ricarica la pagina o cambia canale (il client se ne va già da solo)
    else if (Date.now() - orphans.get(key)! > 25_000) {
      orphans.delete(key);
      void roomService.removeParticipant(room, p.identity).catch(() => {});
    }
  }
}

/** dove è collegata adesso questa persona (stanza e dispositivo) */
export async function userSessions(userId: string): Promise<{ room: string; channelId: string; deviceId: string }[]> {
  const out: { room: string; channelId: string; deviceId: string }[] = [];
  for (const r of await roomService.listRooms()) {
    const ch = channelOf(r.name);
    if (!ch) continue; // numParticipants di ListRooms arriva in ritardo: non fidarsi
    for (const p of await roomService.listParticipants(r.name)) {
      if (p.identity === userId) out.push({ room: r.name, channelId: ch, deviceId: p.attributes?.[ATTR_DEVICE] ?? '' });
    }
  }
  return out;
}

/** messaggio del server a una sola persona in una stanza */
export async function sendTo(room: string, userId: string, msg: DataMessage) {
  await roomService.sendData(room, new TextEncoder().encode(JSON.stringify(msg)), DataPacket_Kind.RELIABLE, {
    topic: DATA_TOPIC,
    destinationIdentities: [userId],
  });
}

/**
 * Aggiorna subito i permessi di chi è in voce (ruoli o canale cambiati, silenziato/riattivato): togliere il microfono
 * dai permessi lo stacca davvero, anche da un client modificato.
 */
export async function refreshVoicePerms(userId: string) {
  for (const s of await userSessions(userId)) {
    const sources = sourcesFor(userId, channelPerms(userId, s.channelId));
    await roomService
      .updateParticipant(s.room, userId, {
        attributes: serverAttrs(userId),
        permission: {
          canSubscribe: !serverDeafened.has(userId),
          canPublish: sources.length > 0,
          canPublishSources: sources,
          canPublishData: true,
          canUpdateMetadata: true,
        },
      })
      .catch(() => {});
    for (const v of await roomService.listParticipants(s.room).catch(() => []))
      if (viewerOwner(v.identity) === userId)
        await roomService
          .updateParticipant(s.room, v.identity, { permission: { ...viewerGrant(userId, s.channelId), canUpdateMetadata: true } })
          .catch(() => {});
    presence.touch(s.room);
  }
}

/** aggiorna tutti quelli in voce (dopo un cambio di ruoli o di eccezioni) */
export async function refreshAllVoicePerms() {
  const ids = new Set<string>();
  for (const list of Object.values(presence.snapshot)) for (const m of list) ids.add(m.userId);
  for (const id of ids) await refreshVoicePerms(id).catch(() => {});
}

/** toglie la persona da tutte le stanze (l'altro dispositivo riceve "PARTICIPANT_REMOVED"), spettatori compresi */
export async function kickUser(userId: string, viewers = true) {
  if (viewers) await removeViewers(userId).catch(() => {});
  for (const s of await userSessions(userId)) {
    await roomService.removeParticipant(s.room, userId).catch(() => {});
    presence.touch(s.room);
  }
}

interface ChannelRow {
  id: string;
  name: string;
  position: number;
  icon: string | null;
  user_limit: number;
  status: string | null;
}
/** i canali che questa persona vede, con i suoi permessi in ognuno */
export function listChannels(userId: string): Channel[] {
  return (getDb().prepare('SELECT id, name, position, icon, user_limit, status FROM channels ORDER BY position, created_at').all() as ChannelRow[])
    .map((c) => ({
      id: c.id,
      name: c.name,
      position: c.position,
      icon: c.icon ? `${c.icon}.webp` : null,
      userLimit: c.user_limit,
      status: c.status,
      perms: channelPerms(userId, c.id),
      private: isPrivate(c.id),
    }))
    .filter((c) => c.perms.view);
}

const setting = (k: string) =>
  (getDb().prepare('SELECT value FROM app_settings WHERE key = ?').get(k) as { value: string | null } | undefined)?.value ?? null;

/** nome e immagine del gruppo, canale AFK */
export function groupInfo(): import('@brusio/shared').GroupInfo {
  const icon = setting('group_icon');
  return {
    name: setting('group_name'),
    icon: icon ? `${icon}.webp` : null,
    afkChannelId: setting('afk_channel'),
    afkTimeoutMin: Number(setting('afk_timeout') ?? 10) || 10,
  };
}

// ── presenze ────────────────────────────────────────────────────────────────
// Le webhook di LiveKit dicono chi entra ed esce; un giro ogni pochi secondi aggiorna mute/deafen
// (gli attributi non hanno una webhook). Chi è nello stesso canale li vede comunque in tempo reale da LiveKit.

type Listener = (p: PresenceMap) => void;

class PresenceStore {
  private map: PresenceMap = {};
  private listeners = new Set<Listener>();
  private pending = new Map<string, NodeJS.Timeout>();

  get snapshot(): PresenceMap {
    return this.map;
  }

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** aggiorna una stanza tra poco (raggruppa le webhook ravvicinate) */
  touch(room: string) {
    if (this.pending.has(room)) return;
    this.pending.set(
      room,
      setTimeout(() => {
        this.pending.delete(room);
        void this.refreshRoom(room);
      }, 150),
    );
  }

  private async refreshRoom(room: string) {
    const ch = channelOf(room);
    if (!ch) return;
    try {
      const parts = await roomService.listParticipants(room);
      this.set(ch, toMembers(parts));
    } catch {
      // stanza chiusa o non ancora creata
      this.set(ch, []);
    }
  }

  async refreshAll() {
    try {
      const rooms = await roomService.listRooms();
      const next: PresenceMap = {};
      await Promise.all(
        rooms.map(async (r) => {
          const ch = channelOf(r.name);
          if (!ch) return;
          const parts = await roomService.listParticipants(r.name);
          dropOrphans(r.name, parts);
          const members = toMembers(parts);
          if (members.length) next[ch] = members;
        }),
      );
      if (JSON.stringify(next) !== JSON.stringify(this.map)) {
        this.map = next;
        this.emit();
      }
    } catch (e) {
      console.warn('presenze: LiveKit non risponde', (e as Error).message);
    }
  }

  private set(ch: string, members: PresenceMember[]) {
    const next = { ...this.map };
    if (members.length) next[ch] = members;
    else delete next[ch];
    if (JSON.stringify(next) === JSON.stringify(this.map)) return;
    this.map = next;
    this.emit();
  }

  private emit() {
    for (const l of this.listeners) l(this.map);
  }
}

interface RoomPart {
  identity: string;
  name?: string;
  attributes?: Record<string, string>;
  tracks: { source: TrackSource; muted: boolean }[];
}

/** le persone nella stanza: gli spettatori non contano, ma si segna chi stanno guardando */
function toMembers(parts: RoomPart[]): PresenceMember[] {
  return parts
    .filter((p) => !viewerOwner(p.identity))
    .map((p) => {
      const w = parts.find((v) => viewerOwner(v.identity) === p.identity && v.attributes?.[ATTR_WATCHING])?.attributes?.[ATTR_WATCHING];
      return w ? { ...toMember(p), alsoWatching: w } : toMember(p);
    });
}

function toMember(p: RoomPart): PresenceMember {
  const mic = p.tracks.find((t) => t.source === TrackSource.MICROPHONE);
  return {
    userId: p.identity,
    displayName: p.name || p.identity,
    muted: !mic || mic.muted,
    deafened: p.attributes?.[ATTR_DEAFENED] === '1',
    serverMuted: silenced.has(p.identity),
    serverDeafened: serverDeafened.has(p.identity),
    streaming: p.tracks.some((t) => t.source === TrackSource.SCREEN_SHARE),
    camera: p.tracks.some((t) => t.source === TrackSource.CAMERA && !t.muted),
  };
}

export const presence = new PresenceStore();

export function startPresencePolling(intervalMs = 4000) {
  void presence.refreshAll();
  return setInterval(() => void presence.refreshAll(), intervalMs);
}
