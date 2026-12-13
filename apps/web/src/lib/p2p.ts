// Collegamento diretto tra due persone nello stesso canale (rete locale o VPN), solo se conviene.
//
// - RTCPeerConnection SENZA server STUN/TURN: si usano solo gli indirizzi delle schede di rete, quindi
//   funziona solo se i due dispositivi si raggiungono direttamente (stessa LAN, o una VPN come Tailscale).
// - Messaggi di segnalazione attraverso LiveKit (data channel, topic `brusio.p2p`, solo al destinatario).
// - Si confronta il ping diretto con il percorso via server (ping mio + ping suo): si usa il diretto solo se è
//   nettamente e stabilmente più veloce (mediana di ~30 s); si torna al server se peggiora a lungo o se cade.
// - Una volta collegati, ognuno manda la sua voce ANCHE per la via diretta (pochi kbit/s con DTX); ognuno decide
//   per conto suo da dove ASCOLTARE l'altro: in modalità diretta la sua traccia sul server non si riceve più.
//   La voce va comunque anche al server, per gli altri del canale e per l'indicatore di chi parla.
import type { Room } from 'livekit-client';
import { api } from './api';
import { audio, bindOutput, speakers } from './output';

/** Opus: la banda la decide chi RICEVE (fmtp della descrizione remota). Voce 64 kbit/s, audio del gioco stereo 128. */
const opusHq = (sdp: string, stereo = false) =>
  sdp.replace(/^(a=fmtp:(\d+) [^\r\n]*useinbandfec=1[^\r\n]*)/gm, (line) =>
    line.includes('maxaveragebitrate') ? line : `${line};maxaveragebitrate=${stereo ? 128000 : 64000}${stereo ? ';stereo=1;sprop-stereo=1' : ''}`,
  );

/** segnala al server perché il diretto non è riuscito (finisce nel log, serve a capire i casi reali) */
const diag = (msg: string) => void api.diag(`p2p: ${msg}`);

export const P2P_TOPIC = 'brusio.p2p';

export type LinkState = 'prova' | 'diretto' | 'server';
export type LinkVia = 'lan' | 'vpn' | 'diretto';
export interface LinkInfo {
  state: LinkState;
  via: LinkVia | null;
  /** ping diretto (andata e ritorno), ms */
  rtt: number | null;
}

type Signal =
  | { t: 'offer' | 'answer'; sdp: string }
  | { t: 'ice'; c: RTCIceCandidateInit }
  | { t: 'bye' }
  // stream dello schermo in diretto: w = voglio guardarti, so/sa = offerta/risposta, si = candidati,
  // su = smetto di guardare (dallo spettatore) o non trasmetto più (da chi trasmette)
  | { t: 'sw' }
  | { t: 'so' | 'sa'; sdp: string }
  // o = 1: il messaggio viene da chi trasmette (serve se due persone si guardano a vicenda)
  | { t: 'si'; c: RTCIceCandidateInit; o?: 1 }
  // m = 1 (solo da chi trasmette): guardate in più persone, per ora passa al server; sd = sei rimasto solo, riprova il diretto
  | { t: 'su'; o?: 1; m?: 1 }
  | { t: 'sd' };

interface Peer {
  id: string;
  pc: RTCPeerConnection;
  info: LinkInfo;
  pendingIce: RTCIceCandidateInit[];
  connectTimer: ReturnType<typeof setTimeout> | null;
  evalTimer: ReturnType<typeof setInterval> | null;
  el: HTMLAudioElement | null;
  unbind?: () => void;
  src: MediaStreamAudioSourceNode | null;
  gain: GainNode | null;
  /** misura la voce che arriva, per accendere l'icona di chi parla */
  meter: AnalyserNode | null;
  /** ultime misure (ms): via diretta e via server */
  direct: number[];
  server: number[];
  /** fino a quando non si cambia percorso */
  holdUntil: number;
  /** voce ricevuta in diretto: totale e ricostruita a ogni misura (per la qualità) */
  heard: { total: number; gaps: number }[];
  /** la voce in diretto arrivava a pezzi: fino ad allora niente video in diretto */
  brokenUntil: number;
}

export interface P2PHost {
  room: () => Room | null;
  myId: () => string | undefined;
  micTrack: () => MediaStreamTrack | null;
  myPing: () => number | null;
  theirPing: (id: string) => number | null;
  /** volume con cui sentire questa persona (0 = muto, già considera il deafen) */
  volume: (id: string) => number;
  changed: () => void;
  /** le mie tracce di condivisione schermo (video, audio del gioco), se sto trasmettendo */
  screenTracks: () => {
    video: MediaStreamTrack | null;
    audio: MediaStreamTrack | null;
    kbps: (lan: boolean) => number;
    fps: number;
    keep: RTCDegradationPreference;
  };
  /** chi sta guardando il mio schermo (una voce per dispositivo; i secondi dispositivi hanno un id a parte) */
  watchers: () => string[];
  /** lo stream diretto non è riuscito: guardare via server */
  streamFallback: (id: string) => void;
}

const CONNECT_TIMEOUT = 8_000;
// La scelta diretto/server si fa sulla mediana delle ultime misure, non su una sola: con una linea che oscilla
// (47-137 ms visti su Starlink) si passava dall'uno all'altro ogni pochi secondi, e ogni passaggio è uno scatto.
// Il server è in Milano e spesso va quanto il diretto: a parità si sta sul server, più regolare.
const BETTER_BY = 15;
const WORSE_BY = 0;
/** parte della voce ricostruita dal browser (buchi veri, non silenzio) oltre la quale il diretto non va bene */
const MAX_GAPS = 0.02;
const SAMPLES = 8; // una ogni 4 s: ~30 s di storia
const MIN_SAMPLES = 4; // fuori casa il diretto si usa dopo ~15 s di misure buone
const HOLD = 30_000; // dopo un cambio non si cambia di nuovo per almeno 30 s
const REST = 5 * 60_000; // diretto peggiorato: si resta sul server per 5 minuti
const median = (l: number[]) => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)] ?? 0;

const peers = new Map<string, Peer>();
let host: P2PHost | null = null;

export function initP2P(h: P2PHost) {
  host = h;
  // per la diagnostica dalla console
  (globalThis as { __brusioP2P?: () => RTCPeerConnection[] }).__brusioP2P = () => [...peers.values()].map((p) => p.pc);
}

export const linkInfo = (id: string): LinkInfo | null => peers.get(id)?.info ?? null;
export const isDirect = (id: string) => peers.get(id)?.info.state === 'diretto';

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
  closeOut(id);
  if (inStream?.id === id) closeIn(false);
  const p = peers.get(id);
  if (!p) return;
  if (notify) void send(id, { t: 'bye' });
  if (p.connectTimer) clearTimeout(p.connectTimer);
  if (p.evalTimer) clearInterval(p.evalTimer);
  p.pc.close();
  p.src?.disconnect();
  p.gain?.disconnect();
  p.meter?.disconnect();
  p.unbind?.();
  if (p.el) {
    p.el.srcObject = null;
    p.el.remove();
  }
  peers.delete(id);
  host?.changed();
}

export function closeAll() {
  for (const id of [...peers.keys()]) removePeer(id);
  for (const id of [...outStreams.keys()]) closeOut(id);
  if (inStream) closeIn(false);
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
    meter: null,
    direct: [],
    server: [],
    holdUntil: 0,
    heard: [],
    brokenUntil: 0,
  };
  // chi propone crea la linea audio; chi risponde usa quella dell'offerta (vedi onSignal)
  if (initiator) preferRed(pc.addTransceiver(host?.micTrack() ?? 'audio', { direction: 'sendrecv' }));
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

/**
 * RED: ogni pacchetto porta anche la voce di quello prima, così uno perso non si sente (come già fa la voce via
 * server). Costa pochi kbit/s. Chi non lo supporta usa Opus normale.
 */
function preferRed(t: RTCRtpTransceiver) {
  const codecs = RTCRtpReceiver.getCapabilities?.('audio')?.codecs ?? [];
  if (!t.setCodecPreferences || !codecs.some((c) => c.mimeType.toLowerCase() === 'audio/red')) return;
  const rank = (c: { mimeType: string }) => ['audio/red', 'audio/opus'].indexOf(c.mimeType.toLowerCase()) >>> 0;
  try {
    t.setCodecPreferences([...codecs].sort((a, b) => rank(a) - rank(b)));
  } catch {
    /* resta la scelta del browser */
  }
}

/** quota di voce ricostruita negli ultimi ~30 s (0-1); null = troppo poca voce per dirlo */
function gapsOf(p: Peer, stats: RTCStatsReport): number | null {
  stats.forEach((s) => {
    if (s.type === 'inbound-rtp' && s.kind === 'audio')
      p.heard.push({ total: (s.totalSamplesReceived ?? 0) - (s.silentConcealedSamples ?? 0), gaps: (s.concealedSamples ?? 0) - (s.silentConcealedSamples ?? 0) });
  });
  if (p.heard.length > SAMPLES) p.heard.shift();
  const a = p.heard[0];
  const b = p.heard.at(-1);
  if (!a || !b || b.total - a.total < 48_000 * 4) return null;
  return Math.max(0, b.gaps - a.gaps) / (b.total - a.total);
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
  if (!p.el) p.unbind = bindOutput(el); // anche se muto: in Chrome serve alla cancellazione dell'eco
  p.el = el;
  const c = audio();
  p.src?.disconnect();
  p.src = c.createMediaStreamSource(stream);
  p.gain ??= c.createGain();
  p.src.connect(p.gain).connect(speakers());
  if (!p.meter) {
    p.meter = c.createAnalyser();
    p.meter.fftSize = 2048; // ~43 ms: abbastanza per una sillaba
  }
  p.src.connect(p.meter);
  applyVolume(p);
}

function applyVolume(p: Peer) {
  if (p.gain) p.gain.gain.value = p.info.state === 'diretto' ? (host?.volume(p.id) ?? 1) : 0;
}

const meterBuf = new Float32Array(2048);
/** livello (0-1) della voce che arriva in diretto, prima del mio volume; null = non la ricevo in diretto */
export function directLevel(id: string): number | null {
  const p = peers.get(id);
  if (p?.info.state !== 'diretto' || !p.meter || p.meter.context.state !== 'running') return null;
  p.meter.getFloatTimeDomainData(meterBuf);
  let sum = 0;
  for (const x of meterBuf) sum += x * x;
  return Math.sqrt(sum / meterBuf.length);
}

export function applyP2PVolumes() {
  peers.forEach(applyVolume);
}

function setState(p: Peer, state: LinkState, via: LinkVia | null = p.info.via, rtt: number | null = p.info.rtt) {
  const was = p.info.state;
  p.info = { state, via, rtt };
  if (state !== was) {
    applyVolume(p);
    if (state !== 'prova') diag(`voce ${p.id}: ${state}${via ? ` (${via})` : ''}${rtt != null ? `, ${rtt} ms` : ''}`);
  }
  host?.changed();
}

const isPrivateV4 = (a: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(a);
/** due IPv6 pubblici della stessa rete di casa (stesso /64): il traffico resta in casa */
const v6net = (a: string) => {
  if (!a.includes(':')) return null;
  const [head = '', tail = ''] = a.toLowerCase().split('::');
  const parts = head.split(':').filter(Boolean);
  if (parts.length < 4 && tail === '' && !a.includes('::')) return null;
  while (parts.length < 4) parts.push('0');
  return parts.slice(0, 4).map((x) => x.padStart(4, '0')).join(':');
};
const sameV6Net = (a: string, b: string) => {
  const x = v6net(a);
  return !!x && x === v6net(b);
};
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
  let remoteId: string | undefined;
  stats.forEach((s) => {
    if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') {
      if (typeof s.currentRoundTripTime === 'number') rtt = Math.round(s.currentRoundTripTime * 1000);
      localId = s.localCandidateId;
      remoteId = s.remoteCandidateId;
    }
  });
  if (rtt === null) return;
  type Cand = { address?: string; ip?: string; networkType?: string; candidateType?: string };
  const local = localId ? (stats.get(localId) as Cand | undefined) : undefined;
  const remote = remoteId ? (stats.get(remoteId) as Cand | undefined) : undefined;
  // Safari chiama il campo «ip» invece di «address», e a volte nasconde l'indirizzo dietro un nome «.local»
  const addr = (local?.address ?? local?.ip ?? '').toLowerCase();
  const raddr = (remote?.address ?? remote?.ip ?? '').toLowerCase();
  const isVpn = (a: string) => isCgnatV4(a) || a.startsWith('fd7a:115c:a1e0');
  const isLan = (a: string) => isPrivateV4(a) || /^f[cd]/.test(a) || /^fe80/.test(a) || a.endsWith('.local');
  const via: LinkVia =
    local?.networkType === 'vpn' || isVpn(addr) || isVpn(raddr)
      ? 'vpn'
      : isLan(addr) ||
          isLan(raddr) ||
          sameV6Net(addr, raddr) ||
          // tutti e due indirizzi delle schede (niente server in mezzo) e pochi ms: siete nella stessa casa
          (local?.candidateType === 'host' && remote?.candidateType === 'host' && rtt <= 5)
        ? 'lan'
        : 'diretto';

  // percorso via server: io → server → lui → server → io = mio ping + suo ping
  const mine = host?.myPing();
  const theirs = host?.theirPing(p.id);
  const viaServer = mine != null && theirs != null ? mine + theirs : null;
  p.direct.push(rtt);
  if (p.direct.length > SAMPLES) p.direct.shift();
  if (viaServer !== null) {
    p.server.push(viaServer);
    if (p.server.length > SAMPLES) p.server.shift();
  }
  const direct = median(p.direct);
  const server = p.server.length ? median(p.server) : null;
  const gaps = gapsOf(p, stats);
  const broken = gaps !== null && gaps > MAX_GAPS;
  if (broken) p.brokenUntil = Date.now() + REST;
  const now = Date.now();
  let state = p.info.state === 'prova' ? 'server' : p.info.state;
  if (broken && server !== null) {
    // la voce arriva a pezzi: si passa al server, qualunque sia il ping
    if (state === 'diretto') diag(`voce ${p.id} in diretto a pezzi: ${(gaps * 100).toFixed(1)}% ricostruita, ${direct} ms`);
    state = 'server';
    p.holdUntil = now + REST;
  } else if (via === 'lan' && direct <= 10 && now >= p.holdUntil) {
    // stessa casa: sempre in diretto, senza aspettare
    if (server === null || direct < server) state = 'diretto';
  } else if (server !== null && p.direct.length >= MIN_SAMPLES && now >= p.holdUntil) {
    if (state !== 'diretto' && direct + BETTER_BY < server) {
      state = 'diretto';
      p.holdUntil = now + HOLD;
    } else if (state === 'diretto' && direct > server + WORSE_BY) {
      state = 'server';
      p.holdUntil = now + REST;
    }
  }
  rtt = direct;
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
  if (msg.t === 'sw' || msg.t === 'so' || msg.t === 'sa' || msg.t === 'si' || msg.t === 'su' || msg.t === 'sd') return onStreamSignal(from, msg);
  let p = peers.get(from);
  try {
    if (msg.t === 'offer') {
      if (p) removePeer(from);
      p = newPeer(from, false);
      await p.pc.setRemoteDescription({ type: 'offer', sdp: opusHq(msg.sdp) });
      const mic = host?.micTrack();
      for (const t of p.pc.getTransceivers()) {
        t.direction = 'sendrecv';
        preferRed(t);
        if (mic) await t.sender.replaceTrack(mic);
      }
      await flushIce(p);
      const answer = await p.pc.createAnswer();
      await p.pc.setLocalDescription(answer);
      await send(from, { t: 'answer', sdp: answer.sdp ?? '' });
    } else if (msg.t === 'answer' && p) {
      await p.pc.setRemoteDescription({ type: 'answer', sdp: opusHq(msg.sdp) });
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

// ── stream dello schermo in diretto ───────────────────────────────────────────
// Con un solo spettatore fuori casa si usa il diretto appena il collegamento regge (vedi videoDirect); da due in su
// passa tutto dal server. Nei passaggi il percorso vecchio resta acceso finché il nuovo non mostra un fotogramma.
// Chi trasmette apre una connessione apposta per ogni spettatore diretto; gli altri guardano via server.

interface InStream {
  id: string;
  pc: RTCPeerConnection;
  stream: MediaStream | null;
  pendingIce: RTCIceCandidateInit[];
  timer: ReturnType<typeof setTimeout> | null;
  ok: boolean;
  /** stavo già guardando via server: il server resta finché il diretto non è pronto */
  upgrade: boolean;
  /** sto tornando al server: il diretto resta finché il server non è pronto */
  leaving: boolean;
}
let inStream: InStream | null = null;
interface OutStream {
  pc: RTCPeerConnection;
  pendingIce: RTCIceCandidateInit[];
  /** lo spettatore sta passando al server: si chiude tra poco */
  closing?: boolean;
}
const outStreams = new Map<string, OutStream>();

/** statistiche dello stream che sto guardando in diretto (per la riga sotto al nome) */
export async function directStreamStats(): Promise<RTCStatsReport | null> {
  return (inStream?.ok && (await inStream.pc.getStats().catch(() => null))) || null;
}

/** stream che sto ricevendo in diretto da questa persona (null = non in diretto, o non ancora arrivato) */
export const directStream = (id: string): MediaStream | null => (inStream?.id === id && inStream.ok ? inStream.stream : null);
/** sto guardando (o provando a guardare) in diretto: lo schermo dal server non si riceve */
export const isStreamDirect = (id: string) => inStream?.id === id && !inStream.leaving && (inStream.ok || !inStream.upgrade);
/** passato al server solo perché guardano in più persone */
export const streamShared = (id: string) => held.has(id);

/**
 * Il video va in diretto quando il collegamento c'è e regge, anche se la voce preferisce il server per pochi ms.
 * Dentro una VPN lenta (Tailscale che passa da un relay) scatta: lì si guarda dal server.
 */
function videoDirect(id: string): boolean {
  const p = peers.get(id);
  if (!p || p.pc.connectionState !== 'connected') return false;
  if (p.info.via === 'lan') return p.info.state === 'diretto';
  if (p.info.via !== 'diretto') return p.info.state === 'diretto' && (p.info.rtt ?? 999) <= 10;
  if (p.direct.length < MIN_SAMPLES || Date.now() < p.brokenUntil) return false;
  return !p.server.length || median(p.direct) <= median(p.server) + 30;
}

/** aspetta che il video nuovo abbia davvero un fotogramma (massimo 4 s) */
export async function firstFrame(stats: () => Promise<RTCStatsReport | null | undefined>): Promise<boolean> {
  for (let i = 0; i < 27; i++) {
    let n = 0;
    (await stats().catch(() => null))?.forEach((s) => {
      if (s.type === 'inbound-rtp' && s.kind === 'video') n = s.framesDecoded ?? 0;
    });
    if (n > 0) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

/** lo stream diretto scatta troppo: si passa al server (senza riprovare finché si guarda) */
export function streamStutters(id: string, detail: string): boolean {
  if (inStream?.id !== id || !inStream.ok || linkInfo(id)?.via === 'lan') return false;
  fallback(inStream, `scatta (${detail})`);
  return true;
}

/** persone con cui lo stream diretto è già fallito (per questa visione): niente nuovi tentativi */
const streamFailed = new Set<string>();
/** chi trasmette mi ha mandato al server perché guardiamo in più persone: aspetto il suo «sd» */
const held = new Set<string>();
/** durante watchStream/unwatchStream non si rientra da maybeUpgradeStream */
let switching = false;

/** clic su «Guarda»: prova il diretto se la sua voce arriva già in diretto; false = per ora via server */
export function watchStream(id: string): boolean {
  switching = true;
  try {
    if (inStream) closeIn(true);
    streamFailed.delete(id);
    held.delete(id);
    if (!videoDirect(id)) {
      const l = linkInfo(id);
      diag(`guardo ${id} via server: collegamento ${l?.state ?? 'assente'}${l?.via ? ` (${l.via}, ${l.rtt} ms)` : ''}, per ora`);
      return false;
    }
    return openIn(id);
  } finally {
    switching = false;
  }
}

/**
 * Sto guardando via server ma ora il collegamento diretto c'è (es. ho cliccato «Guarda» appena entrato,
 * prima che il diretto fosse pronto): passo al diretto. Chiamata a ogni cambiamento.
 */
export function maybeUpgradeStream(id: string) {
  if (switching || inStream?.id === id || streamFailed.has(id) || held.has(id) || !videoDirect(id)) return;
  diag(`passo al diretto con ${id} durante la visione`);
  openIn(id, true);
}

function openIn(id: string, upgrade = false): boolean {
  if (inStream) closeIn(true);
  const pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });
  const s: InStream = { id, pc, stream: null, pendingIce: [], timer: null, ok: false, upgrade, leaving: false };
  inStream = s;
  pc.onicecandidate = (e) => e.candidate && void send(id, { t: 'si', c: e.candidate.toJSON() });
  pc.ontrack = (e) => {
    s.stream ??= new MediaStream();
    s.stream.addTrack(e.track);
    if (linkInfo(id)?.via !== 'lan' && 'jitterBufferTarget' in e.receiver) e.receiver.jitterBufferTarget = 150;
    host?.changed();
  };
  pc.onconnectionstatechange = () => {
    if (inStream !== s) return;
    if (pc.connectionState === 'connected') {
      if (s.timer) clearTimeout(s.timer);
      s.timer = null;
      const show = () => {
        if (inStream !== s || s.ok) return;
        s.ok = true;
        host?.changed();
      };
      if (!upgrade) show();
      else
        void firstFrame(() => pc.getStats()).then((ok) => {
          if (ok) show();
          else if (inStream === s) fallback(s, 'collegato ma senza fotogrammi');
        });
    } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
      fallback(s, `stato ${pc.connectionState}`);
    }
  };
  s.timer = setTimeout(() => {
    if (inStream === s && !s.ok)
      fallback(s, `timeout: segnalazione ${pc.signalingState}, ICE ${pc.iceConnectionState}, connessione ${pc.connectionState}`);
  }, CONNECT_TIMEOUT);
  void send(id, { t: 'sw' });
  host?.changed();
  return true;
}

function fallback(s: InStream, why: string, shared = false) {
  if (inStream !== s || s.leaving) return;
  (shared ? held : streamFailed).add(s.id);
  diag(`stream da ${s.id} via server: ${why}`);
  // il diretto funziona ancora: lo tengo finché non arriva il video dal server
  if (s.ok && s.pc.connectionState === 'connected') {
    s.leaving = true;
    s.timer = setTimeout(() => inStream === s && closeIn(true), 5_000);
  } else closeIn(true);
  host?.streamFallback(s.id);
}

/** il video dal server ha il primo fotogramma: il diretto che stavo lasciando si può chiudere */
export function serverStreamReady(id: string) {
  if (inStream?.id === id && inStream.leaving) closeIn(true);
}

/** smetto di guardare in diretto */
export function unwatchStream() {
  switching = true;
  try {
    streamFailed.clear();
    held.clear();
    if (inStream) closeIn(true);
  } finally {
    switching = false;
  }
}

function closeIn(notify: boolean) {
  const s = inStream;
  if (!s) return;
  inStream = null;
  if (s.timer) clearTimeout(s.timer);
  if (notify) void send(s.id, { t: 'su' });
  s.pc.close();
  s.stream?.getTracks().forEach((t) => t.stop());
  host?.changed();
}

function closeOut(id: string, notify = false) {
  const o = outStreams.get(id);
  if (!o) return;
  outStreams.delete(id);
  if (notify) void send(id, { t: 'su', o: 1 });
  o.pc.close();
}

/** lo stream lascia spazio alla voce (vedi guardUplink in voice.ts): 1 = qualità piena */
let outScale = 1;
export async function scaleOutStreams(k: number) {
  outScale = k;
  for (const [id, o] of outStreams)
    for (const s of o.pc.getSenders()) {
      if (s.track?.kind !== 'video') continue;
      const params = s.getParameters();
      const e = params.encodings?.[0];
      const kbps = host?.screenTracks()?.kbps(peers.get(id)?.info.via === 'lan');
      if (!e || !kbps || peers.get(id)?.info.via === 'lan') continue;
      e.maxBitrate = kbps * 1000 * k;
      await s.setParameters(params).catch(() => {});
    }
}

/** ho smesso di trasmettere: chiudo tutti gli stream diretti */
export function stopAllOutStreams() {
  sentToServer.clear();
  for (const id of [...outStreams.keys()]) closeOut(id, true);
}

/** chi guarda in diretto il mio schermo */
export const directWatchers = () => [...outStreams.keys()];

// Ogni spettatore in diretto è una copia in più dello stream che esce dalla MIA linea; dal server invece ne basta
// una per tutti. Quindi fuori casa il diretto si usa solo se guarda UNA persona; in casa sempre (niente internet).
const inHouse = (id: string) => peers.get(id)?.info.via === 'lan';
/** spettatori che costano banda in salita, escluso `except` */
const farWatchers = (except?: string) => (host?.watchers() ?? []).filter((id) => id !== except && !(inHouse(id) && outStreams.has(id)));

/** spettatori mandati al server solo perché erano in più d'uno: rimasti soli, tornano in diretto */
const sentToServer = new Set<string>();
let releaseTimer: ReturnType<typeof setTimeout> | null = null;

/** chiamata quando cambia chi guarda: da due spettatori fuori casa in su tutti sul server, con uno solo in diretto */
export function limitOutStreams() {
  if (farWatchers().length >= 2) {
    if (releaseTimer) clearTimeout(releaseTimer);
    releaseTimer = null;
    const far = [...outStreams].filter(([id, o]) => !inHouse(id) && !o.closing);
    if (far.length) diag(`il mio stream passa tutto dal server: ${farWatchers().length} spettatori fuori casa, basta una copia`);
    for (const [id, o] of far) {
      o.closing = true;
      sentToServer.add(id);
      void send(id, { t: 'su', o: 1, m: 1 });
      setTimeout(() => outStreams.get(id) === o && closeOut(id), 7_000); // di solito chiude lui, appena ha il video dal server
    }
    return;
  }
  // un attimo di calma: chi ricarica la pagina o cambia stream non deve far saltare il video degli altri
  if (sentToServer.size) releaseTimer ??= setTimeout(() => {
    releaseTimer = null;
    if (farWatchers().length >= 2) return;
    const still = host?.watchers() ?? [];
    for (const id of sentToServer) if (still.includes(id)) void send(id, { t: 'sd' });
    sentToServer.clear();
  }, 5_000);
}

async function startOut(id: string) {
  closeOut(id);
  if (!inHouse(id) && farWatchers(id).length) {
    sentToServer.add(id); // c'è già chi guarda: via server
    return void send(id, { t: 'su', o: 1, m: 1 });
  }
  const tr = host?.screenTracks();
  // decide chi guarda (la sua voce mi arriva in diretto); qui basta che il collegamento ci sia
  if (!tr?.video || peers.get(id)?.pc.connectionState !== 'connected') {
    diag(`non trasmetto in diretto a ${id}: ${tr?.video ? 'collegamento non attivo' : 'nessuna traccia video'}`);
    return void send(id, { t: 'su', o: 1 });
  } // non posso: lui guarderà via server
  const pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });
  const o: OutStream = { pc, pendingIce: [] };
  outStreams.set(id, o);
  pc.onicecandidate = (e) => e.candidate && void send(id, { t: 'si', c: e.candidate.toJSON(), o: 1 });
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') closeOut(id);
  };
  const vt = pc.addTransceiver(tr.video, { direction: 'sendonly' });
  // H.265 per primo (stessa qualità con circa metà banda), poi H.264: tutti e due codificati dalla scheda video.
  // Se chi guarda non decodifica H.265, la negoziazione sceglie da sola H.264.
  const caps = RTCRtpSender.getCapabilities?.('video')?.codecs ?? [];
  const rank = (m: string) => (m === 'video/H265' ? 0 : m === 'video/H264' ? 1 : 2);
  if (caps.length) vt.setCodecPreferences([...caps].sort((a, b) => rank(a.mimeType) - rank(b.mimeType)));
  if (tr.audio) pc.addTransceiver(tr.audio, { direction: 'sendonly' });
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const params = vt.sender.getParameters();
    params.encodings = [{ ...(params.encodings?.[0] ?? {}), maxBitrate: tr.kbps(peers.get(id)?.info.via === 'lan') * 1000 * outScale, maxFramerate: tr.fps }];
    (params as RTCRtpSendParameters & { degradationPreference?: string }).degradationPreference = tr.keep;
    await vt.sender.setParameters(params).catch(() => {});
    await send(id, { t: 'so', sdp: offer.sdp ?? '' });
  } catch (e) {
    console.warn('stream diretto', e);
    diag(`offerta stream a ${id} fallita: ${String(e)}`);
    closeOut(id, true);
  }
}

async function onStreamSignal(from: string, msg: Signal) {
  try {
    if (msg.t === 'sw') return void (await startOut(from));
    if (msg.t === 'sd') {
      held.delete(from);
      return void host?.changed(); // se il collegamento regge, qui parte il passaggio al diretto
    }
    if (msg.t !== 'so' && msg.t !== 'sa' && msg.t !== 'si' && msg.t !== 'su') return;
    if (msg.t === 'su') {
      // da chi trasmette: non trasmette più in diretto → via server; dallo spettatore: smette di guardare
      if (msg.o) {
        if (inStream?.id === from) fallback(inStream, msg.m ? 'guardiamo in più persone' : 'chi trasmette ha risposto «non in diretto»', !!msg.m);
      } else closeOut(from);
      return;
    }
    if (msg.t === 'so' && inStream?.id === from) {
      const pc = inStream.pc;
      await pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
      for (const c of inStream.pendingIce.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await send(from, { t: 'sa', sdp: answer.sdp ?? '' });
      return;
    }
    if (msg.t === 'sa') {
      const o = outStreams.get(from);
      if (!o) return;
      // partenza alta invece dei ~300 kbit/s standard: niente immagine sgranata nei primi secondi. In casa mai sotto
      // i 2 Mbit/s (con lo schermo fermo Chrome scenderebbe a 640×360); fuori casa un minimo così alto
      // intaserebbe una linea in affanno (le righe SDP finiscono con \r\n: niente $ nella regex)
      const lan = peers.get(from)?.info.via === 'lan';
      const sdp = opusHq(
        msg.sdp.replace(
          /^(a=fmtp:\d+ [^\r\n]*(?:packetization-mode|tx-mode)[^\r\n]*)/gm,
          `$1;x-google-start-bitrate=${lan ? 6000 : 2500};x-google-min-bitrate=${lan ? 2000 : 500}`,
        ),
        true,
      );
      await o.pc.setRemoteDescription({ type: 'answer', sdp });
      for (const c of o.pendingIce.splice(0)) await o.pc.addIceCandidate(c).catch(() => {});
      return;
    }
    if (msg.t === 'si') {
      const target = msg.o ? (inStream?.id === from ? inStream : null) : outStreams.get(from);
      if (!target) return;
      if (target.pc.remoteDescription) await target.pc.addIceCandidate(msg.c).catch(() => {});
      else target.pendingIce.push(msg.c);
    }
  } catch (e) {
    console.warn('stream diretto', from, e);
    if (inStream?.id === from) fallback(inStream, `errore ${msg.t}: ${String(e)}`);
    else diag(`errore stream ${msg.t} da ${from}: ${String(e)}`);
    closeOut(from, true);
  }
}
