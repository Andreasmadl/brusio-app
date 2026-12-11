// Collegamento diretto tra due persone nello stesso canale (rete locale o VPN), solo se conviene.
//
// - RTCPeerConnection SENZA server STUN/TURN: si usano solo gli indirizzi delle schede di rete, quindi
//   funziona solo se i due dispositivi si raggiungono direttamente (stessa LAN, o una VPN come Tailscale).
// - Messaggi di segnalazione attraverso LiveKit (data channel, topic `brusio.p2p`, solo al destinatario).
// - Si confronta il ping diretto con il percorso via server (ping mio + ping suo): si usa il diretto solo se è
//   più veloce di almeno 5 ms; si torna al server se diventa peggiore di 10 ms o se cade.
// - Una volta collegati, ognuno manda la sua voce ANCHE per la via diretta (pochi kbit/s con DTX); ognuno decide
//   per conto suo da dove ASCOLTARE l'altro: in modalità diretta la sua traccia sul server non si riceve più.
//   La voce va comunque anche al server, per gli altri del canale e per l'indicatore di chi parla.
import type { Room } from 'livekit-client';

export const P2P_TOPIC = 'brusio.p2p';

export type LinkState = 'prova' | 'diretto' | 'server';
export type LinkVia = 'lan' | 'vpn' | 'diretto';
export interface LinkInfo {
  state: LinkState;
  via: LinkVia | null;
  /** ping diretto (andata e ritorno), ms */
  rtt: number | null;
}

type Signal = { t: 'offer' | 'answer'; sdp: string } | { t: 'ice'; c: RTCIceCandidateInit } | { t: 'bye' };

interface Peer {
  id: string;
  pc: RTCPeerConnection;
  info: LinkInfo;
  pendingIce: RTCIceCandidateInit[];
  connectTimer: ReturnType<typeof setTimeout> | null;
  evalTimer: ReturnType<typeof setInterval> | null;
  el: HTMLAudioElement | null;
  src: MediaStreamAudioSourceNode | null;
  gain: GainNode | null;
}

export interface P2PHost {
  room: () => Room | null;
  myId: () => string | undefined;
  micTrack: () => MediaStreamTrack | null;
  myPing: () => number | null;
  theirPing: (id: string) => number | null;
  /** volume con cui sentire questa persona (0 = muto, già considera il deafen) */
  volume: (id: string) => number;
  outputDevice: () => string;
  changed: () => void;
}

const CONNECT_TIMEOUT = 8_000;
const BETTER_BY = 5;
const WORSE_BY = 10;

const peers = new Map<string, Peer>();
let host: P2PHost | null = null;
let ctx: AudioContext | null = null;

export function initP2P(h: P2PHost) {
  host = h;
  // per la diagnostica dalla console
  (globalThis as { __brusioP2P?: () => RTCPeerConnection[] }).__brusioP2P = () => [...peers.values()].map((p) => p.pc);
}

export const linkInfo = (id: string): LinkInfo | null => peers.get(id)?.info ?? null;
export const isDirect = (id: string) => peers.get(id)?.info.state === 'diretto';

function audioCtx(): AudioContext {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    void applyOutput();
  }
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
  return ctx;
}

export async function applyOutput() {
  const dev = host?.outputDevice();
  if (ctx && dev && 'setSinkId' in ctx) {
    await (ctx as AudioContext & { setSinkId(id: string): Promise<void> }).setSinkId(dev === 'default' ? '' : dev).catch(() => {});
  }
}

async function send(to: string, msg: Signal) {
  const room = host?.room();
  if (!room) return;
  await room.localParticipant
    .publishData(new TextEncoder().encode(JSON.stringify(msg)), { reliable: true, destinationIdentities: [to], topic: P2P_TOPIC })
    .catch(() => {});
}

/** una nuova persona nel canale: chi ha l'id "minore" propone il collegamento */
export function addPeer(id: string) {
  const me = host?.myId();
  if (!me || id === me || peers.has(id)) return;
  if (me < id) void start(id, true);
}

export function removePeer(id: string, notify = false) {
  const p = peers.get(id);
  if (!p) return;
  if (notify) void send(id, { t: 'bye' });
  if (p.connectTimer) clearTimeout(p.connectTimer);
  if (p.evalTimer) clearInterval(p.evalTimer);
  p.pc.close();
  p.src?.disconnect();
  p.gain?.disconnect();
  if (p.el) {
    p.el.srcObject = null;
    p.el.remove();
  }
  peers.delete(id);
  host?.changed();
}

export function closeAll() {
  for (const id of [...peers.keys()]) removePeer(id);
  void ctx?.close().catch(() => {});
  ctx = null;
}

function newPeer(id: string, initiator: boolean): Peer {
  const pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });
  const p: Peer = {
    id,
    pc,
    info: { state: 'prova', via: null, rtt: null },
    pendingIce: [],
    connectTimer: null,
    evalTimer: null,
    el: null,
    src: null,
    gain: null,
  };
  // chi propone crea la linea audio; chi risponde usa quella dell'offerta (vedi onSignal)
  if (initiator) pc.addTransceiver(host?.micTrack() ?? 'audio', { direction: 'sendrecv' });
  pc.onicecandidate = (e) => e.candidate && void send(id, { t: 'ice', c: e.candidate.toJSON() });
  pc.ontrack = (e) => attachAudio(p, e.streams[0] ?? new MediaStream([e.track]));
  pc.onconnectionstatechange = () => {
    const s = pc.connectionState;
    if (s === 'connected') {
      if (p.connectTimer) clearTimeout(p.connectTimer);
      p.connectTimer = null;
      if (!p.evalTimer) {
        p.evalTimer = setInterval(() => void evaluate(p), 4_000);
        setTimeout(() => void evaluate(p), 1_000);
      }
    } else if (s === 'failed' || s === 'closed') {
      giveUp(p);
    } else if (s === 'disconnected') {
      setState(p, 'server');
    }
  };
  p.connectTimer = setTimeout(() => {
    if (pc.connectionState !== 'connected') giveUp(p);
  }, CONNECT_TIMEOUT);
  peers.set(id, p);
  host?.changed();
  return p;
}

/** niente collegamento diretto possibile: resta via server (senza ritentare finché qualcuno non rientra) */
function giveUp(p: Peer) {
  if (p.evalTimer) clearInterval(p.evalTimer);
  p.evalTimer = null;
  p.pc.close();
  setState(p, 'server', null, null);
}

function attachAudio(p: Peer, stream: MediaStream) {
  // Chrome: l'audio remoto entra nel grafo WebAudio solo se è collegato anche a un elemento (muto)
  const el = p.el ?? document.createElement('audio');
  el.muted = true;
  el.srcObject = stream;
  void el.play().catch(() => {});
  p.el = el;
  const c = audioCtx();
  p.src?.disconnect();
  p.src = c.createMediaStreamSource(stream);
  p.gain ??= c.createGain();
  p.src.connect(p.gain).connect(c.destination);
  applyVolume(p);
}

function applyVolume(p: Peer) {
  if (p.gain) p.gain.gain.value = p.info.state === 'diretto' ? (host?.volume(p.id) ?? 1) : 0;
}

export function applyP2PVolumes() {
  peers.forEach(applyVolume);
}

function setState(p: Peer, state: LinkState, via: LinkVia | null = p.info.via, rtt: number | null = p.info.rtt) {
  const was = p.info.state;
  p.info = { state, via, rtt };
  if (state !== was) applyVolume(p);
  host?.changed();
}

const isPrivateV4 = (a: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(a);
const isCgnatV4 = (a: string) => {
  const m = /^100\.(\d+)\./.exec(a);
  return !!m && Number(m[1]) >= 64 && Number(m[1]) <= 127;
};

/** misura il ping diretto e decide se conviene rispetto al server */
async function evaluate(p: Peer) {
  if (p.pc.connectionState !== 'connected') return;
  const stats = await p.pc.getStats().catch(() => null);
  if (!stats) return;
  let rtt: number | null = null;
  let localId: string | undefined;
  stats.forEach((s) => {
    if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') {
      if (typeof s.currentRoundTripTime === 'number') rtt = Math.round(s.currentRoundTripTime * 1000);
      localId = s.localCandidateId;
    }
  });
  if (rtt === null) return;
  const local = localId ? (stats.get(localId) as { address?: string; networkType?: string } | undefined) : undefined;
  const addr = local?.address ?? '';
  const via: LinkVia =
    local?.networkType === 'vpn' || isCgnatV4(addr) || addr.toLowerCase().startsWith('fd7a:115c:a1e0')
      ? 'vpn'
      : isPrivateV4(addr) || /^f[cde]/i.test(addr)
        ? 'lan'
        : 'diretto';

  // percorso via server: io → server → lui → server → io = mio ping + suo ping
  const mine = host?.myPing();
  const theirs = host?.theirPing(p.id);
  const viaServer = mine != null && theirs != null ? mine + theirs : null;
  let state = p.info.state === 'prova' ? 'server' : p.info.state;
  if (viaServer === null) {
    // ping non ancora noti: solo un collegamento chiaramente locale si usa subito
    if (rtt <= 10 && via === 'lan') state = 'diretto';
  } else if (state !== 'diretto' && rtt + BETTER_BY < viaServer) {
    state = 'diretto';
  } else if (state === 'diretto' && rtt > viaServer + WORSE_BY) {
    state = 'server';
  }
  setState(p, state, via, rtt);
}

/** messaggio di segnalazione da un altro partecipante */
export async function onSignal(from: string, raw: Uint8Array) {
  let msg: Signal;
  try {
    msg = JSON.parse(new TextDecoder().decode(raw)) as Signal;
  } catch {
    return;
  }
  if (msg.t === 'bye') return removePeer(from);
  let p = peers.get(from);
  try {
    if (msg.t === 'offer') {
      if (p) removePeer(from);
      p = newPeer(from, false);
      await p.pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
      const mic = host?.micTrack();
      for (const t of p.pc.getTransceivers()) {
        t.direction = 'sendrecv';
        if (mic) await t.sender.replaceTrack(mic);
      }
      await flushIce(p);
      const answer = await p.pc.createAnswer();
      await p.pc.setLocalDescription(answer);
      await send(from, { t: 'answer', sdp: answer.sdp ?? '' });
    } else if (msg.t === 'answer' && p) {
      await p.pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
      await flushIce(p);
    } else if (msg.t === 'ice' && p) {
      if (p.pc.remoteDescription) await p.pc.addIceCandidate(msg.c).catch(() => {});
      else p.pendingIce.push(msg.c);
    }
  } catch (e) {
    console.warn('p2p', from, e);
    if (p) giveUp(p);
  }
}

async function flushIce(p: Peer) {
  for (const c of p.pendingIce.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
}

async function start(id: string, initiator: boolean) {
  const p = newPeer(id, initiator);
  if (!initiator) return;
  try {
    const offer = await p.pc.createOffer();
    await p.pc.setLocalDescription(offer);
    await send(id, { t: 'offer', sdp: offer.sdp ?? '' });
  } catch (e) {
    console.warn('p2p offerta', e);
    giveUp(p);
  }
}

/** quando cambia il mio microfono (es. riapertura), aggiorno le tracce dirette */
export function refreshMic() {
  const mic = host?.micTrack() ?? null;
  peers.forEach((p) => p.pc.getSenders().forEach((s) => void s.replaceTrack(mic).catch(() => {})));
}
