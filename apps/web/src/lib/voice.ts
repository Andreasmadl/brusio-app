// Sessione vocale: un canale alla volta. Pubblica la traccia elaborata dal MicEngine.
import {
  type AudioCaptureOptions,
  ConnectionQuality,
  DisconnectReason,
  LocalAudioTrack,
  type Participant,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
  type RemoteVideoTrack,
  Room,
  RoomEvent,
  Track,
  AudioPresets,
  ScreenSharePresets,
} from 'livekit-client';
import { ATTR_CAMERA, ATTR_DEAFENED, ATTR_PING, ATTR_PRIORITY, ATTR_SERVER_DEAF, ATTR_SILENCED, ATTR_WATCHING, DATA_TOPIC, type DataMessage } from '@brusio/shared';
import { chime } from './chimes';
import { micEngine } from '../audio/engine';
import { api, ApiError, deviceId } from './api';
import { stopViewer } from './viewer';
import { applyOutput, audio, bindOutput, sinkOnContext } from './output';
import { onSoundMessage, playPresenceSound } from './sounds';
import { useApp, useSettings, type VoiceParticipant } from './store';

const HOLDER = 'voice';

let room: Room | null = null;
let localTrack: LocalAudioTrack | null = null;
import * as p2p from './p2p';

let joinSeq = 0;
let myPing: number | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let talkTimer: ReturnType<typeof setInterval> | null = null;

/** ping verso il server: tempo di andata e ritorno della connessione WebRTC (ICE) */
async function measurePing() {
  const report = await localTrack?.getRTCStatsReport().catch(() => undefined);
  let rtt: number | null = null;
  report?.forEach((s) => {
    if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded' && typeof s.currentRoundTripTime === 'number')
      rtt = Math.round(s.currentRoundTripTime * 1000);
  });
  if (rtt === null || !room) return;
  const changed = myPing === null || Math.abs(rtt - myPing) >= 3;
  myPing = rtt;
  if (changed) await room.localParticipant.setAttributes({ [ATTR_PING]: String(rtt) }).catch(() => {});
  snapshot();
}
/** false finché la connessione non è completa: chi c'era già non fa partire il suono d'ingresso */
let ready = false;

const app = () => useApp.getState();

// L'audio degli altri va collegato a un elemento <audio> (con webAudioMix l'elemento resta muto e il suono
// passa dal grafo WebAudio, che permette volumi oltre il 100% e la scelta dell'uscita).
let audioBox: HTMLDivElement | null = null;
function audioContainer() {
  if (!audioBox) {
    audioBox = document.createElement('div');
    audioBox.id = 'brusio-audio';
    audioBox.hidden = true;
    document.body.appendChild(audioBox);
  }
  return audioBox;
}

/** elementi audio che seguono l'uscita scelta */
const unbinds = new Map<HTMLMediaElement, () => void>();

/** cosa voglio ricevere: la voce di tutti; lo schermo (video + audio del gioco) solo di chi sto guardando */
function wanted(pub: RemoteTrackPublication, p: RemoteParticipant) {
  // la voce di chi è collegato in diretta arriva dal collegamento diretto, non dal server
  if (pub.source === Track.Source.Microphone) return !p2p.isDirect(p.identity);
  // lo schermo: solo di chi sto guardando, e solo se non lo ricevo già in diretto
  if (pub.source === Track.Source.ScreenShare || pub.source === Track.Source.ScreenShareAudio)
    // (nei passaggi i due video si sovrappongono un attimo, l'audio no)
    return (
      app().watching === p.identity &&
      !p2p.isStreamDirect(p.identity) &&
      (pub.source === Track.Source.ScreenShare || !p2p.directStream(p.identity))
    );
  // webcam: sempre (è leggera), tranne con l'audio disattivato da un moderatore
  if (pub.source === Track.Source.Camera) return true;
  return false;
}

function syncSubscriptions() {
  room?.remoteParticipants.forEach((p) =>
    p.trackPublications.forEach((pub) => {
      const want = wanted(pub, p);
      if (pub.isDesired !== want) pub.setSubscribed(want);
    }),
  );
}

/** ms di riserva per lo stream fuori casa: assorbe gli sbalzi della linea (Starlink, WiFi) invece di scattare */
export const STREAM_BUFFER = 150;

const settings = () => useSettings.getState().settings;

function qualityName(q: ConnectionQuality): string {
  return q ?? 'unknown';
}

// ── chi parla ────────────────────────────────────────────────────────────────
// Il server segnala chi parla solo se la voce è forte e dura abbastanza: parole brevi o dette piano non
// accendevano l'icona. Chi parla manda audio solo a microfono aperto (altrimenti silenzio vero), quindi
// basta misurare quello che arriva, dal collegamento diretto o dal server.
const TALK_LEVEL = 0.004; // circa -48 dBFS
const TALK_HOLD = 300; // ms: l'icona non sfarfalla tra una sillaba e l'altra
interface Talk {
  on: boolean;
  last: number;
  stamp: number;
  stampAt: number;
}
const talk = new Map<string, Talk>();

/** livello della voce che arriva dal server; null = non la ricevo da lì */
function serverLevel(p: RemoteParticipant, t: Talk, now: number): number | null {
  const track = p.getTrackPublication(Track.Source.Microphone)?.track as RemoteTrack | undefined;
  const src = track?.receiver?.getSynchronizationSources?.()[0];
  if (src?.audioLevel === undefined) return null;
  // con il DTX nel silenzio non arrivano pacchetti e il browser ripete l'ultimo livello: se è vecchio non vale
  if (src.timestamp !== t.stamp) {
    t.stamp = src.timestamp;
    t.stampAt = now;
  }
  return now - t.stampAt < 200 ? src.audioLevel : 0;
}

function pollTalkers() {
  if (!room) return;
  const now = performance.now();
  let changed = false;
  room.remoteParticipants.forEach((p) => {
    let t = talk.get(p.identity);
    if (!t) talk.set(p.identity, (t = { on: false, last: -1e9, stamp: 0, stampAt: 0 }));
    const level = p2p.directLevel(p.identity) ?? serverLevel(p, t, now);
    if (level === null ? p.isSpeaking : level > TALK_LEVEL) t.last = now;
    const on = now - t.last < TALK_HOLD;
    if (on !== t.on) {
      t.on = on;
      changed = true;
    }
  });
  if (changed) snapshot();
}

function talking(p: Participant): boolean {
  const mic = p.getTrackPublication(Track.Source.Microphone);
  return !!mic && !mic.isMuted && (talk.get(p.identity)?.on ?? p.isSpeaking);
}

function snapshot() {
  if (!room) return;
  const list: VoiceParticipant[] = [];
  const all: Participant[] = [room.localParticipant, ...room.remoteParticipants.values()];
  for (const p of all) {
    const mic = p.getTrackPublication(Track.Source.Microphone);
    const isLocal = p === room.localParticipant;
    const screen = p.getTrackPublication(Track.Source.ScreenShare);
    list.push({
      id: p.identity,
      name: p.name || p.identity,
      isLocal,
      speaking: isLocal ? app().localOpen && !app().muted && app().canSpeak : talking(p),
      muted: isLocal ? app().muted || !app().canSpeak : !mic || mic.isMuted,
      deafened: p.attributes[ATTR_DEAFENED] === '1',
      quality: qualityName(p.connectionQuality),
      streaming: !!screen && !screen.isMuted,
      watchers: [
        ...new Set([
          ...all.filter((o) => o !== p && o.attributes[ATTR_WATCHING] === p.identity).map((o) => o.identity),
          // chi guarda da un secondo dispositivo: lo dice il server
          ...(app().presence[app().channelId ?? ''] ?? []).filter((m) => m.alsoWatching === p.identity).map((m) => m.userId),
        ]),
      ],
      ping: isLocal ? myPing : Number(p.attributes[ATTR_PING]) || null,
      link: isLocal ? null : p2p.linkInfo(p.identity),
      silenced: p.attributes[ATTR_SILENCED] === '1',
      serverDeafened: p.attributes[ATTR_SERVER_DEAF] === '1',
      camera: !!p.getTrackPublication(Track.Source.Camera) && !p.getTrackPublication(Track.Source.Camera)!.isMuted,
      priority: p.attributes[ATTR_PRIORITY] === '1',
    });
  }
  // chime quando qualcuno inizia o finisce una diretta
  const live = new Set(list.filter((x) => x.streaming && !x.isLocal).map((x) => x.id));
  if (ready) {
    for (const id of live) if (!wasLive.has(id)) chime('streamStart');
    for (const id of wasLive) if (!live.has(id)) chime('streamStop');
  }
  wasLive = live;
  // priorità: se qualcuno con priorità parla, gli altri si abbassano
  const prio = list.some((x) => x.priority && x.speaking && !x.isLocal);
  if (prio !== prioActive) {
    prioActive = prio;
    applyAllVolumes();
  }
  // la persona che guardavo ha smesso di condividere o è uscita
  const w = app().watching;
  if (w && !list.some((x) => x.id === w && x.streaming)) void stopWatching();
  list.sort((a, b) => a.name.localeCompare(b.name, 'it'));
  app().set({ participants: list });
  if (app().sharing) p2p.limitOutStreams();
}

useApp.subscribe((s, prev) => {
  if (room && s.presence !== prev.presence) snapshot();
});

let wasLive = new Set<string>();
let prioActive = false;

/** volume della voce di una persona per me: 0 se l'ho silenziata o ho il deafen; più basso se parla qualcuno con priorità */
function voiceVolume(id: string): number {
  if (app().deafened || settings().mutedUsers.includes(id)) return 0;
  const pos = settings().userVolumes[id] ?? 1;
  // sotto il 100% il cursore segue l'orecchio: con una scala lineare a metà corsa si sente quasi uguale (-6 dB)
  const v = pos < 1 ? pos * pos : pos;
  const pr = room?.remoteParticipants.get(id)?.attributes[ATTR_PRIORITY] === '1';
  return prioActive && !pr ? v * 0.3 : v;
}

/** volume effettivo di una persona (0 se ho il deafen) */
function applyVolume(p: RemoteParticipant) {
  const cap = (v: number) => (sinkOnContext ? v : Math.min(v, 1));
  const deaf = app().deafened;
  p.setVolume(cap(voiceVolume(p.identity)), Track.Source.Microphone);
  p.setVolume(cap(deaf ? 0 : settings().streamVolume), Track.Source.ScreenShareAudio);
}

export function applyAllVolumes() {
  room?.remoteParticipants.forEach(applyVolume);
  p2p.applyP2PVolumes();
}

p2p.initP2P({
  room: () => room,
  myId: () => room?.localParticipant.identity,
  micTrack: directMic,
  myPing: () => myPing,
  theirPing: (id) => Number(room?.remoteParticipants.get(id)?.attributes[ATTR_PING]) || null,
  volume: (id) => voiceVolume(id),
  changed: () => {
    const w = app().watching;
    if (w) p2p.maybeUpgradeStream(w);
    syncSubscriptions();
    snapshot();
  },
  screenTracks: () => {
    const lp = room?.localParticipant;
    const q = STREAM;
    return {
      video: lp?.getTrackPublication(Track.Source.ScreenShare)?.track?.mediaStreamTrack ?? null,
      audio: lp?.getTrackPublication(Track.Source.ScreenShareAudio)?.track?.mediaStreamTrack ?? null,
      kbps: (lan) => (lan ? q.kbpsLan : q.kbpsDirect),
      fps: q.fps,
      keep: 'maintain-framerate' as RTCDegradationPreference,
    };
  },
  watchers: () => {
    const me = room?.localParticipant.identity;
    if (!room || !me) return [];
    return [
      ...[...room.remoteParticipants.values()].filter((p) => p.attributes[ATTR_WATCHING] === me).map((p) => p.identity),
      // secondi dispositivi «solo stream» (anche il mio): guardano sempre dal server
      ...(app().presence[app().channelId ?? ''] ?? []).filter((m) => m.alsoWatching === me).map((m) => `${m.userId}~2`),
    ];
  },
  streamFallback: () => {
    syncSubscriptions();
    snapshot();
  },
});

export async function join(channelId: string, takeover = false, opts: { silent?: boolean; moved?: boolean } = {}) {
  // qui sto solo guardando lo stream: entrare con la voce toglie l'altro dispositivo, quindi prima lo chiedo
  const v = app().viewer;
  if (v && !takeover) {
    app().set({ takeover: { channelId, otherChannelId: v.channelId } });
    return;
  }
  await stopViewer();
  const seq = ++joinSeq;
  await cleanup('idle', undefined, true);
  app().set({ takeover: undefined, notice: undefined });
  // prima chiedo il token: se sono collegato da un altro dispositivo non apro nemmeno il microfono
  let tok: { token: string; url: string };
  try {
    tok = await api.token(channelId, deviceId(), takeover);
  } catch (e) {
    if (e instanceof ApiError && e.code === 'gia_connesso' && e.channelId) {
      app().set({ takeover: { channelId, otherChannelId: e.channelId } });
      return;
    }
    app().set({ conn: 'error', connError: e instanceof Error ? e.message : String(e) });
    return;
  }
  if (seq !== joinSeq) return;
  app().set({ channelId, conn: 'connecting', connError: undefined, participants: [] });
  try {
    await micEngine.acquire(HOLDER, settings());
    const { token, url } = tok;
    // l'uscita scelta va impostata PRIMA di ricevere le voci, altrimenti il primo istante esce dalle casse
    // (prima del microfono il browser può non conoscere ancora le cuffie). Se non risponde, si entra lo stesso.
    audio();
    await Promise.race([applyOutput(), new Promise((ok) => setTimeout(ok, 3000))]);
    if (seq !== joinSeq) return;

    const r = new Room({
      adaptiveStream: false,
      // dynacast: se nessuno guarda il mio schermo, il mio PC non codifica nemmeno il video
      dynacast: true,
      // l'uscita la gestisce lib/output.ts, uguale per voce, diretto e suoni
      webAudioMix: sinkOnContext ? { audioContext: audio() } : false,
      stopLocalTrackOnUnpublish: false,
      disconnectOnPageLeave: true,
    });
    // L'uscita è solo di lib/output.ts. A ogni cambio nell'elenco dei dispositivi LiveKit rimetterebbe da solo
    // quella predefinita, e la voce salterebbe tra casse e cuffie.
    const switchDevice = r.switchActiveDevice.bind(r);
    r.switchActiveDevice = async (kind, id, exact) => (kind === 'audiooutput' ? true : switchDevice(kind, id, exact));
    room = r;
    (globalThis as { __brusioRoom?: Room }).__brusioRoom = r; // per la diagnostica dalla console

    ready = false;
    r.on(RoomEvent.ParticipantConnected, (p) => {
      applyVolume(p);
      if (ready) p2p.addPeer(p.identity);
      if (ready) {
        chime('userJoin');
        // il suo suono d'ingresso, se non ha scelto di entrare in silenzio
        if (p.attributes['brusio.quiet'] !== '1') playPresenceSound(p.identity, 'entry');
      }
      snapshot();
    })
      .on(RoomEvent.ParticipantDisconnected, (p) => {
        p2p.removePeer(p.identity);
        if (ready) {
          chime('userLeave');
          playPresenceSound(p.identity, 'exit');
        }
        snapshot();
      })
      .on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
        if (participant && topic === p2p.P2P_TOPIC) return void p2p.onSignal(participant.identity, payload);
        // i suoni li manda SOLO il server: un messaggio da un partecipante si ignora
        if (participant || topic !== DATA_TOPIC) return;
        try {
          const m = JSON.parse(new TextDecoder().decode(payload)) as DataMessage;
          if (m.t === 'sound') onSoundMessage(m);
          else if (m.t === 'kick') kickedBy = m.byName;
          else if (m.t === 'move') {
            const ch = app().channels.find((c) => c.id === m.channelId)?.name ?? 'un altro canale';
            void join(m.channelId, false, { moved: true }).then(() => app().set({ notice: `${m.byName} ti ha spostato in «${ch}».` }));
          }
        } catch {
          /* messaggio non valido */
        }
      })
      .on(RoomEvent.ActiveSpeakersChanged, snapshot)
      .on(RoomEvent.TrackMuted, snapshot)
      .on(RoomEvent.TrackUnmuted, snapshot)
      .on(RoomEvent.TrackPublished, (pub, p) => {
        if (wanted(pub, p)) pub.setSubscribed(true);
        snapshot();
      })
      .on(RoomEvent.TrackUnpublished, snapshot)
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, pub, p) => {
        if (pub.source === Track.Source.ScreenShare || pub.source === Track.Source.ScreenShareAudio) track.setPlayoutDelay(STREAM_BUFFER / 1000);
        if (track.kind === Track.Kind.Audio) {
          const el = track.attach();
          audioContainer().appendChild(el);
          unbinds.set(el, bindOutput(el));
        }
        if (pub.source === Track.Source.ScreenShare)
          void p2p.firstFrame(() => (track as RemoteVideoTrack).getRTCStatsReport()).then(() => p2p.serverStreamReady(p.identity));
        bumpVideo();
        applyVolume(p);
        snapshot();
      })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        track.detach().forEach((el) => {
          unbinds.get(el)?.();
          unbinds.delete(el);
          el.remove();
        });
        bumpVideo();
        snapshot();
      })
      .on(RoomEvent.LocalTrackUnpublished, (pub) => {
        // anche quando si preme «Interrompi condivisione» nella barra del browser
        if (pub.source === Track.Source.ScreenShare) app().set({ sharing: false });
        if (pub.source === Track.Source.Camera) app().set({ cameraOn: false });
        snapshot();
      })
      .on(RoomEvent.ParticipantAttributesChanged, snapshot)
      // un moderatore mi ha silenziato/riattivato o il mio gruppo è cambiato: il server cambia i permessi
      .on(RoomEvent.ParticipantPermissionsChanged, (_prev, p) => {
        if (p === r.localParticipant) void syncMic(r);
        snapshot();
      })
      .on(RoomEvent.ConnectionQualityChanged, snapshot)
      .on(RoomEvent.Reconnecting, () => app().set({ conn: 'reconnecting' }))
      .on(RoomEvent.Reconnected, () => app().set({ conn: 'connected' }))
      .on(RoomEvent.Disconnected, (reason) => {
        if (room !== r) return;
        void cleanup('idle');
        if (kickedBy) {
          app().set({ notice: `${kickedBy} ti ha scollegato dal canale.` });
          kickedBy = null;
        } else if (reason === DisconnectReason.DUPLICATE_IDENTITY || reason === DisconnectReason.PARTICIPANT_REMOVED) {
          app().set({ notice: 'Ora sei collegato da un altro dispositivo.' });
        }
      });

    // entrare senza suono d'ingresso: lo dico agli altri con un attributo (lo legge chi è già dentro)
    // niente iscrizione automatica: la voce sì, lo schermo solo quando clicco «Guarda»
    await r.connect(url, token, { autoSubscribe: false });
    if (opts.silent) await r.localParticipant.setAttributes({ 'brusio.quiet': '1' }).catch(() => {});
    if (seq !== joinSeq) {
      await r.disconnect();
      return;
    }
    syncSubscriptions();

    await syncMic(r);
    if (app().deafened) await r.localParticipant.setAttributes({ [ATTR_DEAFENED]: '1' });
    await r.startAudio().catch(() => {});
    applyAllVolumes();
    app().set({ conn: 'connected' });
    ready = true;
    myPing = null;
    pingTimer = setInterval(() => void measurePing(), 10_000);
    talkTimer = setInterval(pollTalkers, 100);
    setTimeout(() => void measurePing(), 2_000);
    r.remoteParticipants.forEach((p) => p2p.addPeer(p.identity));
    const me = app().me;
    chime(opts.moved ? 'moved' : 'join');
    if (me && !opts.silent) playPresenceSound(me.id, 'entry');
    if (opts.silent) setTimeout(() => void r.localParticipant.setAttributes({ 'brusio.quiet': '' }).catch(() => {}), 3000);
    lastActivity = Date.now();
    snapshot();
  } catch (e) {
    if (seq !== joinSeq) return;
    console.error(e);
    await cleanup('error', e instanceof Error ? e.message : String(e));
  }
}

let kickedBy: string | null = null;

/** posso pubblicare il microfono? (permessi LiveKit decisi dal server: lista vuota = tutto permesso) */
function micAllowed(r: Room): boolean {
  const p = r.localParticipant.permissions;
  if (!p) return app().me?.perms.speak ?? true;
  if (!p.canPublish) return false;
  return p.canPublishSources.length === 0 || p.canPublishSources.includes(2 as never); // 2 = MICROPHONE
}

/** pubblica o toglie il microfono secondo i permessi (all'ingresso e quando un moderatore li cambia) */
let micBusy: Promise<void> = Promise.resolve();
function syncMic(r: Room): Promise<void> {
  micBusy = micBusy.then(async () => {
    if (room !== r) return;
    const allowed = micAllowed(r);
    app().set({ canSpeak: allowed });
    if (allowed && !localTrack) {
      const mediaTrack = micEngine.track;
      if (!mediaTrack) throw new Error('microfono non disponibile');
      const t = new LocalAudioTrack(mediaTrack, undefined, true);
      await r.localParticipant.publishTrack(t, {
        source: Track.Source.Microphone,
        dtx: true,
        red: true,
        audioPreset: { maxBitrate: 64_000 }, // la voce al massimo per Opus mono; DTX e RED la tengono leggera
        forceStereo: false,
      });
      localTrack = t;
      if (app().muted || app().deafened) await t.mute();
    } else if (!allowed && localTrack) {
      const t = localTrack;
      localTrack = null;
      await r.localParticipant.unpublishTrack(t, false).catch(() => {});
    }
    p2p.refreshMic();
  });
  return micBusy;
}

/** la voce da mandare in diretto: niente se sono muto, ho le cuffie spente o non posso parlare */
function directMic(): MediaStreamTrack | null {
  if (app().muted || app().deafened || !app().canSpeak) return null;
  return micEngine.track ?? null;
}

async function cleanup(conn: 'idle' | 'error', err?: string, switching = false) {
  if (room && ready && !switching) chime('leave');
  ready = false;
  if (pingTimer) clearInterval(pingTimer);
  pingTimer = null;
  if (talkTimer) clearInterval(talkTimer);
  talkTimer = null;
  talk.clear();
  myPing = null;
  p2p.closeAll();
  const r = room;
  room = null;
  localTrack = null;
  if (r) await r.disconnect().catch(() => {});
  unbinds.forEach((un) => un());
  unbinds.clear();
  if (audioBox) audioBox.replaceChildren();
  await micEngine.release(HOLDER);
  wasLive = new Set();
  prioActive = false;
  app().set({ channelId: null, conn, connError: err, participants: [], localOpen: false, watching: null, sharing: false, canSpeak: true, cameraOn: false, priorityOn: false });
}

export async function leave() {
  if (!room) return;
  await cleanup('idle');
}

export async function setMuted(muted: boolean) {
  // togliere il mute toglie anche il deafen (come ci si aspetta)
  if (!muted && app().deafened) await setDeafened(false);
  if (muted !== app().muted) chime(muted ? 'mute' : 'unmute', true);
  app().set({ muted });
  if (localTrack) await (muted ? localTrack.mute() : localTrack.unmute());
  p2p.refreshMic(); // anche la voce in diretto si ferma
  snapshot();
}

export async function setDeafened(deafened: boolean) {
  if (deafened !== app().deafened) chime(deafened ? 'deafen' : 'undeafen', true);
  app().set({ deafened });
  applyAllVolumes();
  if (localTrack) await (deafened || app().muted ? localTrack.mute() : localTrack.unmute());
  p2p.refreshMic();
  await room?.localParticipant.setAttributes({ [ATTR_DEAFENED]: deafened ? '1' : '' }).catch(() => {});
  snapshot();
}

/** chiamato dal motore del microfono: aggiorna "sto parlando" per me */
micEngine.onLevel((r) => {
  if (r.open) lastActivity = Date.now();
  if (r.open !== app().localOpen) {
    app().set({ localOpen: r.open });
    snapshot();
  }
});

export const isInRoom = () => !!room;

/** ultima volta che ho parlato o toccato qualcosa (per il canale AFK) */
export let lastActivity = Date.now();
export const touchActivity = () => {
  lastActivity = Date.now();
};

// ── webcam ───────────────────────────────────────────────────────────────────
/** cambia quando arriva o se ne va un video (i riquadri lo rileggono) */
function bumpVideo() {
  app().set({ videoTick: app().videoTick + 1 });
}

export async function setCamera(on: boolean): Promise<void> {
  if (!room) return;
  await room.localParticipant.setCameraEnabled(
    on,
    { resolution: { width: 1280, height: 720, frameRate: 30 } },
    { simulcast: true, videoCodec: 'vp9', backupCodec: { codec: 'vp8' } },
  );
  app().set({ cameraOn: on });
  await room.localParticipant.setAttributes({ [ATTR_CAMERA]: on ? '1' : '' }).catch(() => {});
  bumpVideo();
  snapshot();
}

/** traccia della webcam di una persona (anche la mia) */
export function cameraTrack(identity: string) {
  if (!room) return undefined;
  const p = room.localParticipant.identity === identity ? room.localParticipant : room.remoteParticipants.get(identity);
  return p?.getTrackPublication(Track.Source.Camera)?.videoTrack;
}

// ── priorità di parola ───────────────────────────────────────────────────────
export async function setPriority(on: boolean): Promise<void> {
  if (!room) return;
  app().set({ priorityOn: on });
  await room.localParticipant.setAttributes({ [ATTR_PRIORITY]: on ? '1' : '' }).catch(() => {});
  snapshot();
}

// ── condivisione schermo ─────────────────────────────────────────────────────
// Parte via server (LiveKit). Con dynacast, finché nessuno guarda il PC di chi condivide non codifica niente.
// H.264: sui PC Windows usa l'encoder della scheda video, così il gioco non perde FPS.
// Prima la fluidità: 1080p fino a 60 fps con 6 Mbit/s (15 solo in casa). A 12-20 Mbit/s fuori casa scattava.
// Se la linea o il PC non reggono si abbassa la risoluzione e restano i fotogrammi ('maintain-framerate'). Via server c'è anche una copia a
// 720p 30 fps (simulcast): chi ha la linea scarsa riceve quella, gli altri restano al massimo.
export const STREAM = { w: 1920, h: 1080, fps: 60, kbpsServer: 6_000, kbpsLan: 15_000, kbpsDirect: 6_000 } as const;

// La voce viene prima dello stream: se i pacchetti della mia voce verso il server si perdono mentre trasmetto,
// la linea è piena (Starlink in salita ha ~20 Mbit/s) e lo stream si stringe finché la voce torna pulita.
let guardTimer: ReturnType<typeof setInterval> | null = null;
function guardUplink() {
  if (guardTimer) clearInterval(guardTimer);
  let scale = 1;
  let good = 0;
  let last: { sent: number; lost: number } | null = null;
  void p2p.scaleOutStreams(1);
  guardTimer = setInterval(async () => {
    if (!app().sharing || !room) return stopGuard();
    let sent = 0;
    let lost = 0;
    (await localTrack?.getRTCStatsReport().catch(() => undefined))?.forEach((s) => {
      if (s.type === 'outbound-rtp' && s.kind === 'audio') sent += s.packetsSent ?? 0;
      if (s.type === 'remote-inbound-rtp' && s.kind === 'audio') lost += s.packetsLost ?? 0;
    });
    const d = last && { sent: sent - last.sent, lost: lost - last.lost };
    if (d && d.sent >= 0 && d.sent < 80) return; // sto zitto: con pochi pacchetti la misura non dice niente
    last = { sent, lost };
    if (!d || d.sent < 0) return;
    const loss = d.lost / d.sent;
    let next = scale;
    if (loss > 0.03) {
      good = 0;
      next = Math.max(0.3, scale * 0.65);
    } else if (loss < 0.01 && ++good >= 6) {
      good = 0;
      next = Math.min(1, scale * 1.25);
    }
    if (next === scale) return;
    void api.diag(`stream al ${Math.round(next * 100)}%: persa il ${(loss * 100).toFixed(1)}% della mia voce`);
    scale = next;
    void p2p.scaleOutStreams(scale);
    const sender = room.localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track?.sender;
    const params = sender?.getParameters();
    if (!sender || !params?.encodings?.length) return;
    const top = params.encodings.length - 1;
    params.encodings.forEach((e, i) => (e.maxBitrate = (i === top ? STREAM.kbpsServer : 2_000) * 1000 * scale));
    await sender.setParameters(params).catch(() => {});
  }, 5_000);
}
function stopGuard() {
  if (guardTimer) clearInterval(guardTimer);
  guardTimer = null;
}

export async function startSharing(): Promise<void> {
  if (!room) return;
  const q = STREAM;
  await room.localParticipant.setScreenShareEnabled(
    true,
    {
      // restrictOwnAudio: senza l'audio di Brusio. Altrimenti chi guarda sente le voci del canale due volte, e sulla
      // copia dentro lo stream il volume per persona non ha effetto. Audio del gioco così com'è, senza filtri da voce.
      audio: { restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 } as AudioCaptureOptions,
      systemAudio: 'include',
      contentHint: 'motion',
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'include',
      resolution: { width: q.w, height: q.h, frameRate: q.fps },
    },
    {
      videoCodec: 'h264',
      backupCodec: false,
      simulcast: true,
      screenShareSimulcastLayers: [ScreenSharePresets.h720fps30],
      screenShareEncoding: { maxBitrate: q.kbpsServer * 1000, maxFramerate: q.fps },
      degradationPreference: 'maintain-framerate',
      // audio del gioco: stereo ad alta qualità
      audioPreset: AudioPresets.musicHighQualityStereo,
      forceStereo: true,
      dtx: false,
      red: false,
    },
  );
  app().set({ sharing: true });
  guardUplink();
  snapshot();
}

export async function stopSharing(): Promise<void> {
  p2p.stopAllOutStreams();
  await room?.localParticipant.setScreenShareEnabled(false).catch(() => {});
  app().set({ sharing: false });
  snapshot();
}

export async function watch(identity: string): Promise<void> {
  if (!room) return;
  app().set({ watching: identity });
  p2p.watchStream(identity); // in diretto se conviene; altrimenti (o se non riesce) via server
  syncSubscriptions();
  await room.localParticipant.setAttributes({ [ATTR_WATCHING]: identity }).catch(() => {});
  snapshot();
}

export async function stopWatching(): Promise<void> {
  if (!app().watching) return;
  p2p.unwatchStream();
  app().set({ watching: null });
  syncSubscriptions();
  await room?.localParticipant.setAttributes({ [ATTR_WATCHING]: '' }).catch(() => {});
  snapshot();
}

/** traccia video dello schermo di una persona (se ci sono iscritto) */
export function screenTrack(identity: string): RemoteVideoTrack | undefined {
  const p = room?.remoteParticipants.get(identity);
  return p?.getTrackPublication(Track.Source.ScreenShare)?.videoTrack as RemoteVideoTrack | undefined;
}

export const canShareScreen = () => typeof navigator.mediaDevices?.getDisplayMedia === 'function';
