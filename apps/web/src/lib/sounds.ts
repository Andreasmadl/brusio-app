// Suoni: cache locale (Cache API + AudioBuffer in memoria) e riproduzione col volume di ognuno.
// Nessun suono passa come traccia audio: arriva solo "riproduci X" e ognuno lo suona in locale.
import type { DataMessage, PublicUser, Sound } from '@brusio/shared';
import { api } from './api';
import { useApp, useSettings } from './store';

const CACHE = 'brusio-suoni-v1';
const buffers = new Map<string, Promise<AudioBuffer | null>>();
let ctx: AudioContext | null = null;
let ctxSink = 'default';

function audio(): AudioContext {
  if (!ctx) ctx = new AudioContext({ latencyHint: 'interactive' });
  const want = useSettings.getState().settings.outputDeviceId || 'default';
  const c = ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
  if (want !== ctxSink && c.setSinkId) {
    ctxSink = want;
    void c.setSinkId(want === 'default' ? '' : want).catch(() => {});
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

async function fetchCached(file: string): Promise<ArrayBuffer> {
  const url = `/sounds/${file}`;
  if ('caches' in window) {
    const cache = await caches.open(CACHE);
    let res = await cache.match(url);
    if (!res) {
      res = await fetch(url, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`suono ${file}: ${res.status}`);
      await cache.put(url, res.clone());
    }
    return res.arrayBuffer();
  }
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`suono ${file}: ${res.status}`);
  return res.arrayBuffer();
}

function load(file: string): Promise<AudioBuffer | null> {
  let p = buffers.get(file);
  if (!p) {
    p = fetchCached(file)
      .then((ab) => audio().decodeAudioData(ab))
      .catch((e) => {
        console.warn('suono non caricato', file, e);
        buffers.delete(file);
        return null;
      });
    buffers.set(file, p);
  }
  return p;
}

/** precarica tutta la libreria (pochi KB a suono) */
export function preload(list: Sound[]) {
  for (const s of list) void load(s.file);
}

export async function playFile(file: string, volume: number) {
  if (volume <= 0) return;
  const buf = await load(file);
  if (!buf) return;
  const c = audio();
  const src = new AudioBufferSourceNode(c, { buffer: buf });
  const g = new GainNode(c, { gain: volume });
  src.connect(g).connect(c.destination);
  src.start();
}

// ── stato: libreria e profili ───────────────────────────────────────────────
export async function refreshSounds() {
  const list = await api.sounds();
  useApp.getState().set({ sounds: list });
  preload(list);
}

export async function refreshUsers() {
  useApp.getState().set({ users: await api.users() });
}

const soundById = (id: string | null) => (id ? useApp.getState().sounds.find((s) => s.id === id) : undefined);
const userById = (id: string): PublicUser | undefined => useApp.getState().users.find((u) => u.id === id);

/** messaggio "riproduci" arrivato dal server sul data channel */
export function onSoundMessage(m: DataMessage) {
  const st = useSettings.getState().settings;
  const app = useApp.getState();
  if (app.deafened || !st.soundboardEnabled) return;
  if (st.mutedSoundboardUsers.includes(m.by)) return;
  void playFile(m.file, st.soundboardVolume);
  app.set({ lastSound: { by: m.byName, byId: m.by, name: m.name, at: Date.now() } });
}

/** suono d'ingresso (kind 'entry') o d'uscita ('exit') di una persona */
export function playPresenceSound(userId: string, kind: 'entry' | 'exit') {
  const st = useSettings.getState().settings;
  if (useApp.getState().deafened || !st.entrySoundsEnabled) return;
  if (st.mutedEntryUsers.includes(userId)) return;
  const u = userById(userId);
  const s = soundById(kind === 'entry' ? (u?.entrySoundId ?? null) : (u?.exitSoundId ?? null));
  if (s) void playFile(s.file, st.soundboardVolume);
}
