// Secondo dispositivo «solo stream»: con uno parlo, con l'altro guardo. Si entra nella stanza come spettatore
// nascosto (vedi makeViewerToken sul server): niente microfono, niente voci, niente suoni d'ingresso, e gli altri
// non vedono una persona in più. Segue il canale in cui si trova l'altro dispositivo.
// È separato da voice.ts apposta: una sola delle due cose è attiva su questo dispositivo.
import { type RemoteParticipant, type RemoteTrack, type RemoteTrackPublication, type RemoteVideoTrack, Room, RoomEvent, Track } from 'livekit-client';
import { ATTR_WATCHING } from '@brusio/shared';
import { api, ApiError } from './api';
import { applyOutput, audio, bindOutput, sinkOnContext } from './output';
import { useApp, useSettings } from './store';

const app = () => useApp.getState();
let room: Room | null = null;
let seq = 0;
/** stream chiuso a mano: non riaprirlo da solo */
let closed = new Set<string>();
let goneTimer: ReturnType<typeof setTimeout> | null = null;
const audioEls = new Map<HTMLMediaElement, () => void>();

const isScreen = (pub: { source: Track.Source }) => pub.source === Track.Source.ScreenShare || pub.source === Track.Source.ScreenShareAudio;

/** canale in cui sono con l'altro dispositivo */
export function myOtherChannel(): string | null {
  const s = app();
  for (const [ch, list] of Object.entries(s.presence)) if (list.some((m) => m.userId === s.me?.id)) return ch;
  return null;
}

// lo schermo non si spegne mentre si guarda (dove il browser lo permette)
let wake: WakeLockSentinel | null = null;
async function keepAwake() {
  if (!room || wake || document.visibilityState !== 'visible') return;
  wake = (await navigator.wakeLock?.request('screen').catch(() => null)) ?? null;
  wake?.addEventListener('release', () => (wake = null));
}
document.addEventListener('visibilitychange', () => void keepAwake());

function sync() {
  const r = room;
  const v = app().viewer;
  if (!r || !v) return;
  const streams = [...r.remoteParticipants.values()]
    .filter((p) => p.getTrackPublication(Track.Source.ScreenShare))
    .map((p) => ({ id: p.identity, name: p.name || p.identity }));
  closed = new Set([...closed].filter((id) => streams.some((s) => s.id === id)));
  let watching = app().watching;
  if (watching && !streams.some((s) => s.id === watching)) watching = null;
  // il primo stream che non ho chiuso io parte da solo (il mio no: lo sto già facendo con l'altro dispositivo)
  watching ??= streams.find((s) => !closed.has(s.id) && s.id !== app().me?.id)?.id ?? null;
  if (watching !== app().watching) void r.localParticipant.setAttributes({ [ATTR_WATCHING]: watching ?? '' }).catch(() => {});
  app().set({ watching, viewer: { ...v, streams }, videoTick: app().videoTick + 1 });
  r.remoteParticipants.forEach((p) =>
    p.trackPublications.forEach((pub: RemoteTrackPublication) => {
      const want = isScreen(pub) && p.identity === watching;
      if (pub.isDesired !== want) pub.setSubscribed(want);
    }),
  );
}

export function viewerWatch(id: string | null) {
  const now = app().watching;
  if (!id && now) closed.add(now);
  if (id) closed.delete(id);
  app().set({ watching: id });
  void room?.localParticipant.setAttributes({ [ATTR_WATCHING]: id ?? '' }).catch(() => {});
  sync();
}

export const viewerTrack = (id: string) => room?.remoteParticipants.get(id)?.getTrackPublication(Track.Source.ScreenShare)?.videoTrack as RemoteVideoTrack | undefined;

export function applyViewerVolume() {
  const v = useSettings.getState().settings.streamVolume;
  room?.remoteParticipants.forEach((p: RemoteParticipant) => p.setVolume(sinkOnContext ? v : Math.min(v, 1), Track.Source.ScreenShareAudio));
}

export async function startViewer(channelId: string): Promise<void> {
  await stopViewer();
  const n = ++seq;
  app().set({ takeover: undefined, notice: undefined, viewer: { channelId, conn: 'connecting', streams: [] } });
  try {
    audio(); // dentro il clic, altrimenti Safari tiene muto l'audio
    const { token, url } = await api.viewerToken(channelId);
    await Promise.race([applyOutput(), new Promise((ok) => setTimeout(ok, 3000))]);
    if (n !== seq) return;
    const r = new Room({ adaptiveStream: false, webAudioMix: sinkOnContext ? { audioContext: audio() } : false, disconnectOnPageLeave: true });
    const switchDevice = r.switchActiveDevice.bind(r);
    r.switchActiveDevice = async (kind, id, exact) => (kind === 'audiooutput' ? true : switchDevice(kind, id, exact));
    room = r;
    r.on(RoomEvent.TrackPublished, sync)
      .on(RoomEvent.TrackUnpublished, sync)
      .on(RoomEvent.ParticipantDisconnected, sync)
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
        track.setPlayoutDelay(0.15);
        if (track.kind === Track.Kind.Audio) {
          const el = track.attach();
          el.hidden = true;
          document.body.appendChild(el);
          audioEls.set(el, bindOutput(el));
          applyViewerVolume();
        }
        sync();
      })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        track.detach().forEach((el) => {
          const un = audioEls.get(el);
          if (!un) return;
          un();
          audioEls.delete(el);
          el.remove();
        });
        sync();
      })
      .on(RoomEvent.Reconnected, sync)
      .on(RoomEvent.Disconnected, () => {
        if (room === r) void stopViewer('Lo stream su questo dispositivo si è chiuso.');
      });
    await r.connect(url, token, { autoSubscribe: false });
    if (n !== seq) return void r.disconnect();
    await r.startAudio().catch(() => {});
    app().set({ viewer: { channelId, conn: 'connected', streams: [] } });
    sync();
    void keepAwake();
  } catch (e) {
    if (n !== seq) return;
    console.error(e);
    await stopViewer(e instanceof ApiError && e.userMessage ? e.userMessage : 'Non riesco a collegarmi allo stream.');
  }
}

export async function stopViewer(notice?: string): Promise<void> {
  if (!app().viewer) return;
  seq++;
  if (goneTimer) clearTimeout(goneTimer);
  goneTimer = null;
  closed.clear();
  const r = room;
  room = null;
  audioEls.forEach((un, el) => {
    un();
    el.remove();
  });
  audioEls.clear();
  void wake?.release().catch(() => {});
  app().set({ viewer: null, watching: null, ...(notice ? { notice } : {}) });
  await r?.disconnect().catch(() => {});
}

// l'altro dispositivo cambia canale → lo seguo; esce → chiudo (con calma: ricaricando la pagina sparisce un attimo)
useApp.subscribe((s, prev) => {
  if (s.presence === prev.presence || !s.viewer) return;
  const ch = myOtherChannel();
  if (ch) {
    if (goneTimer) clearTimeout(goneTimer);
    goneTimer = null;
    if (ch !== s.viewer.channelId) void startViewer(ch);
  } else goneTimer ??= setTimeout(() => void stopViewer("L'altro dispositivo è uscito dal canale."), 15_000);
});
