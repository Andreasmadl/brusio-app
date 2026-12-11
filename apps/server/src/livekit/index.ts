import { AccessToken, DataPacket_Kind, RoomServiceClient, TrackSource, WebhookReceiver } from 'livekit-server-sdk';
import type { Channel, DataMessage, PresenceMap, PresenceMember, Perms } from '@brusio/shared';
import { ATTR_DEAFENED, ATTR_DEVICE, ATTR_SILENCED, DATA_TOPIC } from '@brusio/shared';
import { permsOf } from '../perms.js';
import type { Me } from '@brusio/shared';
import { config } from '../config.js';
import { getDb } from '../db/index.js';

export const roomService = new RoomServiceClient(config.livekitApiUrl, config.livekitKey, config.livekitSecret);
export const webhookReceiver = new WebhookReceiver(config.livekitKey, config.livekitSecret);

/** Nome della stanza LiveKit di un canale */
export const roomName = (channelId: string) => `ch_${channelId}`;
const channelOf = (room: string) => (room.startsWith('ch_') ? room.slice(3) : null);

/** persone silenziate da un moderatore (fino a che non le riattiva o il server riparte) */
export const silenced = new Set<string>();

/** cosa può pubblicare: voce se può parlare (e non è silenziato), schermo se può condividere */
function sourcesFor(userId: string, p: Perms): TrackSource[] {
  const out: TrackSource[] = [];
  if (p.speak && !silenced.has(userId)) out.push(TrackSource.MICROPHONE);
  if (p.share) out.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO);
  return out;
}

export async function makeToken(me: Me, channelId: string, deviceId: string): Promise<string> {
  const p = permsOf(me.role);
  const at = new AccessToken(config.livekitKey, config.livekitSecret, {
    identity: me.id,
    name: me.displayName,
    ttl: '6h',
    attributes: { [ATTR_DEVICE]: deviceId, [ATTR_SILENCED]: silenced.has(me.id) ? '1' : '' },
  });
  const sources = sourcesFor(me.id, p);
  at.addGrant({
    roomJoin: true,
    room: roomName(channelId),
    canPublish: sources.length > 0,
    // voce + condivisione schermo (video e audio del gioco), secondo i permessi del gruppo
    canPublishSources: sources,
    canSubscribe: true,
    // i "riproduci suono" li manda solo il server: nessun client può fingere o fare spam
    // dati dai client: solo la segnalazione del collegamento diretto (topic brusio.p2p);
    // i messaggi dei suoni i client li accettano SOLO dal server
    canPublishData: true,
    // serve per l'attributo "deafened"
    canUpdateOwnMetadata: true,
  });
  return at.toJwt();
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
 * Aggiorna subito i permessi di chi è in voce (gruppo cambiato, silenziato/riattivato): togliere il microfono
 * dai permessi lo stacca davvero, anche da un client modificato.
 */
export async function refreshVoicePerms(userId: string, group: Me['role']) {
  const p = permsOf(group);
  const sources = sourcesFor(userId, p);
  for (const s of await userSessions(userId)) {
    await roomService
      .updateParticipant(s.room, userId, {
        attributes: { [ATTR_SILENCED]: silenced.has(userId) ? '1' : '' },
        permission: {
          canSubscribe: true,
          canPublish: sources.length > 0,
          canPublishSources: sources,
          canPublishData: true,
          canUpdateMetadata: true,
        },
      })
      .catch(() => {});
  }
}

/** toglie la persona da tutte le stanze (l'altro dispositivo riceve "PARTICIPANT_REMOVED") */
export async function kickUser(userId: string) {
  for (const s of await userSessions(userId)) {
    await roomService.removeParticipant(s.room, userId).catch(() => {});
    presence.touch(s.room);
  }
}

export function listChannels(): Channel[] {
  return (
    getDb().prepare('SELECT id, name, position, icon FROM channels ORDER BY position, created_at').all() as (Omit<Channel, 'icon'> & {
      icon: string | null;
    })[]
  ).map((c) => ({ ...c, icon: c.icon ? `${c.icon}.webp` : null }));
}

/** nome e immagine del gruppo */
export function groupInfo(): import('@brusio/shared').GroupInfo {
  const get = (k: string) => (getDb().prepare('SELECT value FROM app_settings WHERE key = ?').get(k) as { value: string | null } | undefined)?.value ?? null;
  const icon = get('group_icon');
  return { name: get('group_name'), icon: icon ? `${icon}.webp` : null };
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
      this.set(ch, parts.map(toMember));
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
          if (parts.length) next[ch] = parts.map(toMember);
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

function toMember(p: {
  identity: string;
  name?: string;
  attributes?: Record<string, string>;
  tracks: { source: TrackSource; muted: boolean }[];
}): PresenceMember {
  const mic = p.tracks.find((t) => t.source === TrackSource.MICROPHONE);
  return {
    userId: p.identity,
    displayName: p.name || p.identity,
    muted: !mic || mic.muted,
    deafened: p.attributes?.[ATTR_DEAFENED] === '1',
  };
}

export const presence = new PresenceStore();

export function startPresencePolling(intervalMs = 4000) {
  void presence.refreshAll();
  return setInterval(() => void presence.refreshAll(), intervalMs);
}
