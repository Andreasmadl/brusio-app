import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Channel, Me, PresenceMap, PublicUser, Sound, GroupInfo, RoleInfo, ShownStatus } from '@brusio/shared';
import { defaultMicSettings, type MicSettings } from '../audio/engine';

// ── impostazioni personali (solo su questo dispositivo) ─────────────────────
export interface Settings extends MicSettings {
  outputDeviceId: string;
  /** volume per persona, 0..2 (1 = 100%) */
  userVolumes: Record<string, number>;
  /** volume di soundboard e suoni d'ingresso, 0..1.5 */
  soundboardVolume: number;
  soundboardEnabled: boolean;
  entrySoundsEnabled: boolean;
  /** persone di cui non voglio sentire i suoni d'ingresso/uscita */
  mutedEntryUsers: string[];
  /** persone di cui non voglio sentire la soundboard */
  mutedSoundboardUsers: string[];
  /** soundboard chiusa (solo la barra) */
  soundboardCollapsed?: boolean;
  /** volume dell'audio degli stream che guardo, 0..1.5 */
  streamVolume: number;
  /** qualità quando condivido il mio schermo */
  streamQuality: StreamQuality;
  /** persone che ho silenziato io (solo per me) */
  mutedUsers: string[];
  /** suoni preferiti della soundboard */
  favoriteSounds: string[];
  /** suoni di notifica (entra/esce/muto…), come su Discord */
  chimes: Record<string, boolean>;
  chimeVolume: number;
  /** chiedi conferma prima di cambiare canale vocale */
  confirmSwitch: boolean;
  /** elenco dei membri a destra aperto */
  memberListOpen: boolean;
  /** profilo del microfono: isolamento voce (tutti i filtri), studio (niente), personalizzato */
  inputProfile: 'voce' | 'studio' | 'custom';
}

export type StreamQuality = 'fluido' | 'nitido' | 'massimo';

interface SettingsState {
  settings: Settings;
  patch: (p: Partial<Settings>) => void;
  setUserVolume: (userId: string, v: number) => void;
}

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      settings: {
        ...defaultMicSettings,
        outputDeviceId: 'default',
        userVolumes: {},
        soundboardVolume: 0.6,
        soundboardEnabled: true,
        entrySoundsEnabled: true,
        mutedEntryUsers: [],
        mutedSoundboardUsers: [],
        streamVolume: 0.8,
        streamQuality: 'fluido',
        mutedUsers: [],
        favoriteSounds: [],
        chimes: {},
        chimeVolume: 0.5,
        confirmSwitch: false,
        memberListOpen: true,
        inputProfile: 'voce',
      },
      patch: (p) => set((s) => ({ settings: { ...s.settings, ...p } })),
      setUserVolume: (userId, v) =>
        set((s) => ({ settings: { ...s.settings, userVolumes: { ...s.settings.userVolumes, [userId]: v } } })),
    }),
    {
      name: 'brusio.settings',
      version: 1,
      merge: (persisted, current) => ({
        ...current,
        settings: { ...current.settings, ...((persisted as Partial<SettingsState>)?.settings ?? {}) },
      }),
    },
  ),
);

// ── stato dell'app ──────────────────────────────────────────────────────────
export interface VoiceParticipant {
  id: string;
  name: string;
  isLocal: boolean;
  speaking: boolean;
  muted: boolean;
  deafened: boolean;
  /** 'excellent' | 'good' | 'poor' | 'lost' | 'unknown' */
  quality: string;
  /** sta condividendo lo schermo */
  streaming: boolean;
  /** chi sta guardando il suo schermo (identity) */
  watchers: string[];
  /** ping verso il server in ms (null = non ancora misurato) */
  ping: number | null;
  /** collegamento diretto con questa persona (null = nessuno / sono io) */
  link: import('./p2p').LinkInfo | null;
  /** silenziato da un moderatore */
  silenced: boolean;
  /** audio disattivato da un moderatore */
  serverDeafened: boolean;
  /** webcam accesa */
  camera: boolean;
  /** parla con priorità */
  priority: boolean;
}

/** menu contestuale aperto (tasto destro / clic su una persona o un canale) */
export type MenuTarget = { kind: 'user'; userId: string; x: number; y: number } | { kind: 'channel'; channelId: string; x: number; y: number };

export type ConnState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';

interface AppState {
  me: Me | null | undefined; // undefined = sto controllando
  channels: Channel[];
  presence: PresenceMap;
  channelId: string | null;
  conn: ConnState;
  connError?: string;
  participants: VoiceParticipant[];
  muted: boolean;
  deafened: boolean;
  /** posso parlare (permesso del gruppo e non silenziato da un moderatore) */
  canSpeak: boolean;
  /** il gate locale è aperto (mi sto sentendo parlare) */
  localOpen: boolean;
  settingsOpen: boolean;
  sounds: Sound[];
  users: PublicUser[];
  /** sono già collegato da un altro dispositivo: chiedo se usare questo */
  takeover?: { channelId: string; otherChannelId: string };
  /** avviso da mostrare (es. "ora sei collegato da un altro dispositivo") */
  notice?: string;
  /** ultimo suono suonato nel canale (per l'avviso "X ha suonato Y") */
  lastSound?: { by: string; byId?: string; name: string; soundId?: string; at: number };
  /** miei soprannomi per gli altri: userId → soprannome */
  nicknames: Record<string, string>;
  /** identity di chi sto guardando (null = nessuno) */
  watching: string | null;
  /** questo è il secondo dispositivo: mostra solo lo stream (vedi lib/viewer.ts) */
  viewer: { channelId: string; conn: 'connecting' | 'connected'; streams: { id: string; name: string }[] } | null;
  /** sto condividendo il mio schermo */
  sharing: boolean;
  /** nome e immagine del gruppo */
  group: GroupInfo;
  roles: RoleInfo[];
  /** chi è collegato a Brusio e con che stato */
  online: Record<string, Exclude<ShownStatus, 'offline'>>;
  menu: MenuTarget | null;
  /** scheda profilo aperta */
  profile: { userId: string; x: number; y: number } | null;
  soundboardOpen: boolean;
  cameraOn: boolean;
  priorityOn: boolean;
  /** cresce quando arriva o se ne va un video */
  videoTick: number;
  /** sezione delle impostazioni da aprire */
  settingsSection?: string;
  set: (p: Partial<AppState>) => void;
}

export const useApp = create<AppState>()((set) => ({
  me: undefined,
  channels: [],
  presence: {},
  channelId: null,
  conn: 'idle',
  participants: [],
  group: { name: null, icon: null, afkChannelId: null, afkTimeoutMin: 10 },
  roles: [],
  online: {},
  menu: null,
  profile: null,
  soundboardOpen: false,
  cameraOn: false,
  priorityOn: false,
  videoTick: 0,
  muted: false,
  deafened: false,
  canSpeak: true,
  localOpen: false,
  settingsOpen: false,
  sounds: [],
  users: [],
  nicknames: {},
  watching: null,
  viewer: null,
  sharing: false,
  set: (p) => set(p),
}));
