// Tipi e protocollo condivisi tra server e client di Brusio.

export type Role = 'admin' | 'member';

export interface Me {
  id: string;
  username: string;
  displayName: string;
  role: Role;
}

export interface Channel {
  id: string;
  name: string;
  position: number;
}

/** Una persona presente in un canale, come la vede il server (webhook LiveKit). */
export interface PresenceMember {
  userId: string;
  displayName: string;
  muted: boolean;
  deafened: boolean;
}

/** channelId → presenti */
export type PresenceMap = Record<string, PresenceMember[]>;

export interface TokenResponse {
  token: string;
  /** URL wss del server LiveKit (stessa origine, path /rtc) */
  url: string;
}

export interface Sound {
  id: string;
  name: string;
  emoji: string | null;
  ownerId: string;
  ownerName: string;
  durationMs: number;
  /** nome del file (sha256.ogg) sotto /sounds/ */
  file: string;
}

/** Profilo pubblico di un utente (per i suoni d'ingresso/uscita degli altri) */
export interface PublicUser {
  id: string;
  displayName: string;
  entrySoundId: string | null;
  exitSoundId: string | null;
  /** foto profilo: nome del file sotto /avatars/ (null = iniziali) */
  avatar: string | null;
}

/** Eventi inviati dal server sul flusso SSE /api/events */
export type ServerEvent =
  | { type: 'presence'; presence: PresenceMap }
  | { type: 'channels'; channels: Channel[] }
  /** libreria dei suoni o profili cambiati: ricaricare */
  | { type: 'sounds' }
  | { type: 'users' };

/** Attributi LiveKit che ogni partecipante imposta su di sé */
export const ATTR_DEAFENED = 'brusio.deaf';
/** Attributo messo dal server nel token: id del dispositivo (per "usa questo dispositivo") */
export const ATTR_DEVICE = 'brusio.device';
/** Attributo: identity della persona di cui sto guardando lo schermo (vuoto = nessuno) */
export const ATTR_WATCHING = 'brusio.watch';
/** Attributo: il mio ping verso il server in ms (aggiornato ogni 10 s) */
export const ATTR_PING = 'brusio.ping';

/** Risposta 409 del token: sei già collegato da un altro dispositivo */
export interface AlreadyConnected {
  error: 'gia_connesso';
  channelId: string;
}

/** Messaggi sul data channel di LiveKit (li manda SOLO il server) */
export const DATA_TOPIC = 'brusio';
export type DataMessage = { t: 'sound'; soundId: string; file: string; by: string; byName: string; name: string };

export const LIMITS = {
  /** durata massima di un suono della soundboard, ms */
  boardMaxMs: 10_000,
  /** durata massima di un suono d'ingresso/uscita, ms */
  entryMaxMs: 5_000,
  /** dimensione massima del file caricato, byte */
  uploadMaxBytes: 1_000_000,
  /** suoni per utente */
  soundsPerUser: 40,
  /** pausa minima tra due suoni della stessa persona, ms */
  cooldownMs: 3_000,
  /** suoni al minuto per persona */
  perMinute: 10,
} as const;

// ── fase 4: inviti, passkey, amministrazione ─────────────────────────────────

/** Stato di un link d'invito, letto da chi lo apre */
export interface InviteInfo {
  valid: boolean;
  kind?: InviteKind;
  /** per i gruppi: quanti sono già entrati */
  joinedCount?: number;
  /** perché non è valido: scaduto, esaurito, revocato, inesistente */
  reason?: 'scaduto' | 'esaurito' | 'revocato' | 'inesistente';
  invitedBy?: string;
  expiresAt?: number;
}

export interface PasskeyInfo {
  id: string;
  label: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface AdminUser {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  createdAt: number;
  disabled: boolean;
  passkeys: number;
  lastSeenAt: number | null;
}

export type InviteKind = 'personale' | 'gruppo';

export interface AdminInvite {
  id: string;
  kind: InviteKind;
  /** chi è entrato con questo link */
  joined: string[];
  note: string | null;
  createdAt: number;
  expiresAt: number;
  maxUses: number;
  uses: number;
  revoked: boolean;
  createdBy: string;
}

/** Creazione invito: il link completo si vede SOLO in questa risposta */
export interface CreatedInvite extends AdminInvite {
  url: string;
}

export const NAME_RULES = { min: 2, max: 32 } as const;
