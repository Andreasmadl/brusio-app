// Tipi e protocollo condivisi tra server e client di Brusio.

// ── permessi in stile Discord: ruoli con colore e ordine, più eccezioni per canale ─────────────
/** Cosa permette un ruolo. Sì/no, tranne i numeri (attesa dei suoni, quanti suoni caricare). */
export interface Perms {
  /** amministratore: può tutto e ignora le eccezioni dei canali */
  admin: boolean;
  /** vedere i canali */
  view: boolean;
  /** connettersi ai canali vocali */
  join: boolean;
  /** parlare */
  speak: boolean;
  /** video: condividere lo schermo e la webcam */
  share: boolean;
  /** guardare gli stream degli altri */
  watch: boolean;
  /** usare la soundboard */
  play: boolean;
  /** attesa tra un suono e l'altro, secondi (0 = nessuna) */
  cooldownSec: number;
  /** caricare suoni */
  upload: boolean;
  /** quanti suoni può avere caricati */
  maxSounds: number;
  /** suono d'ingresso e d'uscita */
  entrySound: boolean;
  /** spegnere per sé i suoni degli altri */
  muteOthers: boolean;
  /** gestire i suoni (anche eliminare quelli degli altri) */
  deleteAny: boolean;
  /** creare inviti */
  invites: boolean;
  /** gestire i canali */
  channels: boolean;
  /** gestire i ruoli (solo quelli sotto il proprio) */
  roles: boolean;
  /** gestire i membri: assegnare ruoli, bloccare, codici d'accesso */
  users: boolean;
  /** gestire il gruppo: nome, immagine, canale AFK */
  server: boolean;
  /** silenziare i membri (per tutti) */
  muteMembers: boolean;
  /** disattivare l'audio dei membri (per tutti) */
  deafenMembers: boolean;
  /** spostare e scollegare i membri */
  moveMembers: boolean;
  /** parlare con priorità: quando parli, gli altri si abbassano */
  priority: boolean;
  /** impostare lo stato del canale vocale */
  setStatus: boolean;
}
export type PermKey = keyof Perms;
export type BoolPermKey = { [K in PermKey]: Perms[K] extends boolean ? K : never }[PermKey];

/** permessi che si possono cambiare canale per canale (consenti / eredita / nega) */
export const CHANNEL_PERMS = ['view', 'join', 'speak', 'share', 'watch', 'play', 'entrySound', 'muteMembers', 'deafenMembers', 'moveMembers', 'priority', 'setStatus'] as const;
export type ChannelPermKey = (typeof CHANNEL_PERMS)[number];
export type ChannelPerms = Record<ChannelPermKey, boolean>;

export interface PermInfo {
  key: PermKey;
  label: string;
  hint: string;
  section: 'Generali' | 'Membri' | 'Voce' | 'Soundboard';
  kind: 'bool' | 'number';
  min?: number;
  max?: number;
  unit?: string;
}
export const PERM_INFO: PermInfo[] = [
  { key: 'view', section: 'Generali', kind: 'bool', label: 'Vedere i canali', hint: 'Vede i canali e chi c\'è dentro. Tolto in un canale, il canale diventa privato per questo ruolo.' },
  { key: 'channels', section: 'Generali', kind: 'bool', label: 'Gestire i canali', hint: 'Crea, rinomina, riordina ed elimina i canali e ne cambia i permessi.' },
  { key: 'roles', section: 'Generali', kind: 'bool', label: 'Gestire i ruoli', hint: 'Crea e modifica i ruoli che stanno sotto il suo ruolo più alto. Non può dare permessi che non ha.' },
  { key: 'server', section: 'Generali', kind: 'bool', label: 'Gestire il gruppo', hint: 'Cambia nome e immagine del gruppo e il canale AFK.' },
  { key: 'admin', section: 'Generali', kind: 'bool', label: 'Amministratore', hint: 'Può fare tutto e ignora i permessi dei canali. Da dare con attenzione.' },
  { key: 'invites', section: 'Membri', kind: 'bool', label: 'Creare inviti', hint: 'Crea link per far entrare nuove persone.' },
  { key: 'users', section: 'Membri', kind: 'bool', label: 'Gestire i membri', hint: 'Assegna i ruoli (sotto il suo), blocca gli account, genera codici d\'accesso.' },
  { key: 'join', section: 'Voce', kind: 'bool', label: 'Connettersi', hint: 'Entra nei canali vocali.' },
  { key: 'speak', section: 'Voce', kind: 'bool', label: 'Parlare', hint: 'Usa il microfono. Senza, può solo ascoltare.' },
  { key: 'share', section: 'Voce', kind: 'bool', label: 'Video', hint: 'Condivide lo schermo e la webcam.' },
  { key: 'watch', section: 'Voce', kind: 'bool', label: 'Guardare gli stream', hint: 'Guarda lo schermo condiviso dagli altri.' },
  { key: 'priority', section: 'Voce', kind: 'bool', label: 'Priorità di parola', hint: 'Quando parla, la voce degli altri si abbassa per tutti.' },
  { key: 'setStatus', section: 'Voce', kind: 'bool', label: 'Stato del canale vocale', hint: 'Scrive lo stato del canale (es. «Partita a Valorant»).' },
  { key: 'muteMembers', section: 'Voce', kind: 'bool', label: 'Silenziare i membri', hint: 'Toglie il microfono a qualcuno, per tutti.' },
  { key: 'deafenMembers', section: 'Voce', kind: 'bool', label: 'Disattivare l\'audio dei membri', hint: 'Fa sì che qualcuno non senta più nessuno.' },
  { key: 'moveMembers', section: 'Voce', kind: 'bool', label: 'Spostare i membri', hint: 'Sposta le persone tra i canali (anche trascinandole) e le scollega.' },
  { key: 'play', section: 'Soundboard', kind: 'bool', label: 'Usare la soundboard', hint: 'Fa partire i suoni per tutto il canale.' },
  { key: 'cooldownSec', section: 'Soundboard', kind: 'number', min: 0, max: 60, unit: 's', label: 'Attesa tra i suoni', hint: '0 = nessuna attesa. Con più ruoli vale la più corta.' },
  { key: 'upload', section: 'Soundboard', kind: 'bool', label: 'Caricare suoni', hint: 'Aggiunge suoni alla soundboard.' },
  { key: 'maxSounds', section: 'Soundboard', kind: 'number', min: 0, max: 200, label: 'Suoni caricabili', hint: 'Con più ruoli vale il numero più alto.' },
  { key: 'entrySound', section: 'Soundboard', kind: 'bool', label: 'Suono d\'ingresso', hint: 'Sceglie il suono che parte per tutti quando entra o esce.' },
  { key: 'muteOthers', section: 'Soundboard', kind: 'bool', label: 'Spegnere i suoni degli altri', hint: 'Può spegnere per sé la soundboard e gli ingressi degli altri.' },
  { key: 'deleteAny', section: 'Soundboard', kind: 'bool', label: 'Gestire i suoni', hint: 'Modifica (nome, emoji, taglio) ed elimina i suoni di tutti.' },
];

export const NO_PERMS: Perms = {
  admin: false, view: false, join: false, speak: false, share: false, watch: false, play: false, cooldownSec: 0, upload: false,
  maxSounds: 0, entrySound: false, muteOthers: false, deleteAny: false, invites: false, channels: false, roles: false, users: false,
  server: false, muteMembers: false, deafenMembers: false, moveMembers: false, priority: false, setStatus: false,
};
export const ALL_PERMS: Perms = Object.fromEntries(
  Object.entries(NO_PERMS).map(([k, v]) => [k, typeof v === 'boolean' ? true : k === 'maxSounds' ? 200 : 0]),
) as unknown as Perms;

/** somma dei permessi di più ruoli: sì se almeno uno dice sì; attesa più corta, suoni massimi più alti */
export function mergePerms(list: Perms[]): Perms {
  const out: Perms = { ...NO_PERMS, cooldownSec: list.length ? 60 : 0 };
  for (const p of list) {
    for (const k of Object.keys(NO_PERMS) as PermKey[]) {
      if (k === 'cooldownSec') out.cooldownSec = Math.min(out.cooldownSec, p.cooldownSec ?? 0);
      else if (k === 'maxSounds') out.maxSounds = Math.max(out.maxSounds, p.maxSounds ?? 0);
      else if (p[k]) (out as unknown as Record<string, boolean>)[k] = true;
    }
  }
  return out.admin ? { ...ALL_PERMS, cooldownSec: 0, maxSounds: Math.max(out.maxSounds, 100) } : out;
}

/** Un ruolo. «everyone» (isDefault) ce l'hanno tutti e sta sempre in fondo. */
export interface RoleInfo {
  id: string;
  name: string;
  /** colore del nome (#rrggbb) o null */
  color: string | null;
  /** più alto = più importante; everyone = 0 */
  position: number;
  /** mostra i membri separati nell'elenco a destra */
  hoist: boolean;
  isDefault: boolean;
  perms: Perms;
  memberCount: number;
}

/** eccezione di un canale per un ruolo o una persona */
export interface ChannelOverride {
  kind: 'role' | 'user';
  id: string;
  allow: ChannelPermKey[];
  deny: ChannelPermKey[];
}

export type UserStatus = 'online' | 'idle' | 'dnd' | 'invisible';
/** come mi vedono gli altri: invisibile = offline */
export type ShownStatus = 'online' | 'idle' | 'dnd' | 'offline';

/** il ruolo più alto (posizione) tra quelli dati; 0 se nessuno */
export function topPosition(roleIds: string[], roles: RoleInfo[]): number {
  let top = 0;
  for (const r of roles) if (roleIds.includes(r.id) && r.position > top) top = r.position;
  return top;
}

export interface Me {
  id: string;
  username: string;
  displayName: string;
  /** id dei miei ruoli (everyone escluso) */
  roles: string[];
  /** permessi a livello di gruppo (somma dei miei ruoli + everyone) */
  perms: Perms;
  /** proprietario: può tutto, sempre */
  isOwner: boolean;
  /** posizione del mio ruolo più alto (il proprietario: infinito) */
  topPosition: number;
  /** ho un PIN per entrare senza passkey */
  hasPin: boolean;
  bio: string | null;
  pronouns: string | null;
  bannerColor: string | null;
  /** stato scelto da me */
  status: UserStatus;
  customStatus: string | null;
  customEmoji: string | null;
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
  /** posti massimi (0 = nessun limite) */
  userLimit: number;
  /** stato del canale vocale (es. «Partita a Valorant») */
  status: string | null;
  /** i MIEI permessi in questo canale */
  perms: ChannelPerms;
  /** il canale ha eccezioni ai permessi (lucchetto se non lo vede everyone) */
  private: boolean;
}

/** Il gruppo: nome e immagine mostrati in alto (null = «Brusio» e il suo logo) */
export interface GroupInfo {
  name: string | null;
  icon: string | null;
  /** canale dove finisce chi resta inattivo (null = nessuno) */
  afkChannelId: string | null;
  /** minuti di inattività prima dello spostamento */
  afkTimeoutMin: number;
}

/** Una persona presente in un canale, come la vede il server (webhook LiveKit). */
export interface PresenceMember {
  userId: string;
  displayName: string;
  muted: boolean;
  deafened: boolean;
  /** silenziato / audio disattivato da un moderatore */
  serverMuted: boolean;
  serverDeafened: boolean;
  /** condivide lo schermo */
  streaming: boolean;
  /** webcam accesa */
  camera: boolean;
  /** di chi guarda lo schermo con un secondo dispositivo «solo stream» */
  alsoWatching?: string;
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
  /** volume di questo suono per tutti (1 = normale, vedi SOUND_VOLUME) */
  volume: number;
}

/** quanto si può abbassare o alzare un singolo suono */
export const SOUND_VOLUME = { min: 0.2, max: 3 };

/** Profilo pubblico di un utente (per i suoni d'ingresso/uscita degli altri) */
export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  /** id dei ruoli (everyone escluso) */
  roles: string[];
  isOwner: boolean;
  entrySoundId: string | null;
  exitSoundId: string | null;
  /** foto profilo: nome del file sotto /avatars/ (null = iniziali) */
  avatar: string | null;
  bio: string | null;
  pronouns: string | null;
  bannerColor: string | null;
  customStatus: string | null;
  customEmoji: string | null;
  createdAt: number;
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
  | { type: 'group'; group: GroupInfo }
  /** ruoli cambiati: ricaricare /api/roles */
  | { type: 'roles' }
  /** chi è collegato a Brusio e con che stato (chi manca è offline) */
  | { type: 'online'; online: Record<string, Exclude<ShownStatus, 'offline'>> };

/** Attributi LiveKit che ogni partecipante imposta su di sé */
export const ATTR_DEAFENED = 'brusio.deaf';
/** Attributo messo dal server nel token: id del dispositivo (per "usa questo dispositivo") */
export const ATTR_DEVICE = 'brusio.device';
/** Attributo: identity della persona di cui sto guardando lo schermo (vuoto = nessuno) */
export const ATTR_WATCHING = 'brusio.watch';
/** Identità dello spettatore (secondo dispositivo «solo stream»): id utente + questo + id dispositivo. `~` non esiste negli id. */
export const VIEWER_SEP = '~tv~';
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
  | { t: 'sound'; soundId: string; file: string; by: string; byName: string; name: string; volume?: number }
  /** a una sola persona: un moderatore ti sposta in un altro canale */
  | { t: 'move'; channelId: string; byName: string }
  /** a una sola persona: un moderatore ti scollega (arriva subito prima della disconnessione) */
  | { t: 'kick'; byName: string };

/** Attributo messo dal SERVER: «1» = silenziato da un moderatore (il microfono gli è stato tolto) */
export const ATTR_SILENCED = 'brusio.silenced';
/** Attributo messo dal SERVER: «1» = audio disattivato da un moderatore (non sente nessuno) */
export const ATTR_SERVER_DEAF = 'brusio.serverdeaf';
/** Attributo: «1» = sta parlando con priorità */
export const ATTR_PRIORITY = 'brusio.priority';
/** Attributo: «1» = webcam accesa */
export const ATTR_CAMERA = 'brusio.cam';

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
  roles: string[];
  isOwner: boolean;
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
  /** ruolo dato a chi entra con il link (null = solo everyone) */
  roleId: string | null;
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
