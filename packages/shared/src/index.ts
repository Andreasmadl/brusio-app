// Tipi e protocollo condivisi tra server e client di Brusio.

/** Gruppo di permessi di una persona (in API si chiama ancora «role») */
export type Role = 'admin' | 'moderatore' | 'amici' | 'ospiti' | 'indesiderati';
export const GROUPS: Role[] = ['admin', 'moderatore', 'amici', 'ospiti', 'indesiderati'];
export const GROUP_LABEL: Record<Role, string> = {
  admin: 'Admin',
  moderatore: 'Moderatori',
  amici: 'Amici',
  ospiti: 'Ospiti',
  indesiderati: 'Indesiderati',
};
/** gruppi che un moderatore può gestire (spostare persone tra questi, creare inviti per questi) */
export const LOWER_GROUPS: Role[] = ['amici', 'ospiti', 'indesiderati'];

/** Cosa può fare un gruppo. Sì/no, tranne i numeri (attesa dei suoni, quanti suoni caricare). */
export interface Perms {
  /** entrare nei canali vocali (anche solo per ascoltare) */
  join: boolean;
  /** parlare (microfono) */
  speak: boolean;
  /** condividere il proprio schermo */
  share: boolean;
  /** guardare gli stream degli altri */
  watch: boolean;
  /** far partire i suoni della soundboard */
  play: boolean;
  /** attesa tra un suono e l'altro, secondi (0 = nessuna) */
  cooldownSec: number;
  /** caricare suoni */
  upload: boolean;
  /** quanti suoni può avere caricati */
  maxSounds: number;
  /** scegliere il proprio suono d'ingresso e d'uscita */
  entrySound: boolean;
  /** spegnere per sé i suoni degli altri (soundboard, ingressi) e abbassarli a zero */
  muteOthers: boolean;
  /** eliminare i suoni caricati da altri */
  deleteAny: boolean;
  /** creare inviti */
  invites: boolean;
  /** creare, rinominare, spostare ed eliminare canali */
  channels: boolean;
  /** cambiare gruppo alle persone (amici/ospiti/indesiderati) */
  users: boolean;
  /** spostare le persone tra i canali, scollegarle, silenziarle e riattivarle */
  moderate: boolean;
}

export type PermKey = keyof Perms;
/** per la tabella dei permessi: etichetta, tipo e limiti */
export const PERM_INFO: { key: PermKey; label: string; kind: 'bool' | 'number'; min?: number; max?: number; unit?: string }[] = [
  { key: 'join', label: 'Entrare nei canali', kind: 'bool' },
  { key: 'speak', label: 'Parlare', kind: 'bool' },
  { key: 'share', label: 'Condividere lo schermo', kind: 'bool' },
  { key: 'watch', label: 'Guardare gli stream', kind: 'bool' },
  { key: 'play', label: 'Usare la soundboard', kind: 'bool' },
  { key: 'cooldownSec', label: 'Attesa tra i suoni', kind: 'number', min: 0, max: 60, unit: 's' },
  { key: 'upload', label: 'Caricare suoni', kind: 'bool' },
  { key: 'maxSounds', label: 'Suoni caricabili', kind: 'number', min: 0, max: 200 },
  { key: 'entrySound', label: "Suono d'ingresso/uscita", kind: 'bool' },
  { key: 'muteOthers', label: 'Spegnere i suoni degli altri (per sé)', kind: 'bool' },
  { key: 'deleteAny', label: 'Eliminare suoni altrui', kind: 'bool' },
  { key: 'invites', label: 'Creare inviti', kind: 'bool' },
  { key: 'channels', label: 'Gestire i canali', kind: 'bool' },
  { key: 'users', label: 'Cambiare gruppo alle persone', kind: 'bool' },
  { key: 'moderate', label: 'Spostare, silenziare, scollegare', kind: 'bool' },
];

const ALL: Perms = {
  join: true, speak: true, share: true, watch: true, play: true, cooldownSec: 0, upload: true, maxSounds: 100,
  entrySound: true, muteOthers: true, deleteAny: true, invites: true, channels: true, users: true, moderate: true,
};
/** permessi di partenza (scelti l'11/12/2026); l'admin li cambia dal pannello, tranne quelli dell'admin */
export const DEFAULT_PERMS: Record<Role, Perms> = {
  admin: ALL,
  moderatore: { ...ALL, maxSounds: 40 },
  amici: { ...ALL, maxSounds: 40, deleteAny: false, muteOthers: false, invites: false, channels: false, users: false, moderate: false },
  ospiti: {
    join: true, speak: true, share: false, watch: true, play: true, cooldownSec: 5, upload: false, maxSounds: 0,
    entrySound: false, muteOthers: false, deleteAny: false, invites: false, channels: false, users: false, moderate: false,
  },
  indesiderati: {
    join: true, speak: false, share: false, watch: false, play: false, cooldownSec: 0, upload: false, maxSounds: 0,
    entrySound: false, muteOthers: false, deleteAny: false, invites: false, channels: false, users: false, moderate: false,
  },
};

export interface Me {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  /** permessi del mio gruppo */
  perms: Perms;
  /** ho un PIN per entrare senza passkey */
  hasPin: boolean;
}

/** regole del PIN: solo cifre, da 6 a 12, niente sequenze banali */
export const PIN_RULES = { min: 6, max: 12 } as const;
export function pinProblem(pin: string): string | null {
  if (!/^\d+$/.test(pin)) return 'Il PIN deve contenere solo cifre.';
  if (pin.length < PIN_RULES.min || pin.length > PIN_RULES.max) return `Il PIN deve avere da ${PIN_RULES.min} a ${PIN_RULES.max} cifre.`;
  if (/^(\d)\1+$/.test(pin)) return 'Troppo facile: tutte cifre uguali.';
  const asc = '0123456789012345678', desc = '9876543210987654321';
  if (asc.includes(pin) || desc.includes(pin)) return 'Troppo facile: cifre in fila.';
  return null;
}

export interface Channel {
  id: string;
  name: string;
  position: number;
  /** immagine del canale: nome del file sotto /avatars/ (null = icona dell'altoparlante) */
  icon: string | null;
}

/** Il gruppo: nome e immagine mostrati in alto (null = «Brusio» e il suo logo) */
export interface GroupInfo {
  name: string | null;
  icon: string | null;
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
  /** gruppo (serve per mostrare chi è moderatore e per i controlli di moderazione) */
  role: Role;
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
  | { type: 'users' }
  /** gruppi o permessi cambiati: ricaricare /api/me (e gli utenti) */
  | { type: 'perms' }
  /** nome o immagine del gruppo cambiati */
  | { type: 'group'; group: GroupInfo };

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
export type DataMessage =
  | { t: 'sound'; soundId: string; file: string; by: string; byName: string; name: string }
  /** a una sola persona: un moderatore ti sposta in un altro canale */
  | { t: 'move'; channelId: string; byName: string }
  /** a una sola persona: un moderatore ti scollega (arriva subito prima della disconnessione) */
  | { t: 'kick'; byName: string };

/** Attributo messo dal SERVER: «1» = silenziato da un moderatore (il microfono gli è stato tolto) */
export const ATTR_SILENCED = 'brusio.silenced';
/** un moderatore può agire solo su chi sta in un gruppo «sotto» di lui; l'admin su tutti tranne sé */
export function canModerate(actor: Role, target: Role): boolean {
  if (actor === 'admin') return true;
  return actor === 'moderatore' && LOWER_GROUPS.includes(target);
}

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
  hasPin: boolean;
  lastSeenAt: number | null;
}

export type InviteKind = 'personale' | 'gruppo';

export interface AdminInvite {
  id: string;
  kind: InviteKind;
  /** gruppo in cui entra chi usa il link */
  group: Role;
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
