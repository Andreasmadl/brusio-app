/// <reference lib="webworker" />
// AudioWorklet del microfono di Brusio: RNNoise (facoltativo) + attivazione a voce con pre-roll.
// Lavora a blocchi di 480 campioni (10 ms a 48 kHz, quelli che vuole RNNoise).
// Latenza aggiunta: 10 ms (blocco) + PREROLL_FRAMES × 10 ms (per non tagliare l'inizio delle parole).
import createRNNWasmModuleSync from '@jitsi/rnnoise-wasm/dist/rnnoise-sync.js';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}
declare function registerProcessor(name: string, ctor: unknown): void;

const FRAME = 480;
const PREROLL_FRAMES = 2;

export interface MicWorkletParams {
  rnnoise: boolean;
  /** soglia di livello in dBFS (dopo RNNoise) */
  thresholdDb: number;
  /** probabilità di voce minima secondo RNNoise (0..1), usata solo con RNNoise acceso */
  vadProb: number;
  /** ms in cui il microfono resta aperto dopo l'ultima voce */
  holdMs: number;
  /** false = microfono sempre aperto (per il test o per chi lo preferisce) */
  gate: boolean;
  /** guadagno automatico sulla voce: porta la voce a circa -20 dBFS (da -6 a +18 dB) */
  autoGain: boolean;
}

export interface MicWorkletReport {
  /** livello del blocco in dBFS */
  db: number;
  /** probabilità di voce 0..1 (1 se RNNoise è spento) */
  vad: number;
  open: boolean;
  /** rumore di fondo stimato (dB) */
  floor: number;
  /** guadagno automatico applicato adesso (dB) */
  agc: number;
}

interface RnnoiseModule {
  _rnnoise_create(model: number): number;
  _rnnoise_destroy(st: number): void;
  _rnnoise_process_frame(st: number, out: number, input: number): number;
  _malloc(n: number): number;
  _free(p: number): void;
  HEAPF32: Float32Array;
}

class Fifo {
  private buf: Float32Array;
  private r = 0;
  private w = 0;
  size = 0;
  constructor(cap: number) {
    this.buf = new Float32Array(cap);
  }
  push(src: Float32Array) {
    for (let i = 0; i < src.length; i++) {
      this.buf[this.w] = src[i]!;
      this.w = (this.w + 1) % this.buf.length;
    }
    this.size += src.length;
  }
  pushZeros(n: number) {
    this.push(new Float32Array(n));
  }
  pop(dst: Float32Array, n = dst.length) {
    for (let i = 0; i < n; i++) {
      dst[i] = this.buf[this.r]!;
      this.r = (this.r + 1) % this.buf.length;
    }
    this.size -= n;
  }
}

class BrusioMicProcessor extends AudioWorkletProcessor {
  private p: MicWorkletParams = { rnnoise: true, thresholdDb: -50, vadProb: 0.7, holdMs: 300, gate: true, autoGain: true };
  private rnn?: RnnoiseModule;
  private st = 0;
  private inPtr = 0;
  private outPtr = 0;

  private inFifo = new Fifo(FRAME * 8);
  private outFifo = new Fifo(FRAME * 8);
  /** anello di PREROLL_FRAMES+1 blocchi: il più vecchio esce, il nuovo entra (niente allocazioni) */
  private ring = Array.from({ length: PREROLL_FRAMES + 1 }, () => new Float32Array(FRAME));
  private ringIdx = 0;
  private silence = new Float32Array(128);
  private holdLeft = 0;
  private gain = 0;
  private reportEvery = 4;
  private frameCount = 0;
  private lastReport: MicWorkletReport = { db: -100, vad: 0, open: false, floor: -70, agc: 0 };
  /** livello medio della voce (dB), aggiornato solo mentre si parla */
  private speechDb = -20;
  /** guadagno automatico attuale (lineare) */
  private agcLin = 1;
  /** rumore di fondo: scende subito, sale piano (in ~10 s) e solo quando non c'è voce */
  private floor = -70;
  /** probabilità di voce mediata su qualche blocco: un picco isolato non apre */
  private vadAvg = 0;
  /** blocchi consecutivi "da aprire" (servono 2 = 20 ms: i click della tastiera non aprono) */
  private hits = 0;

  constructor() {
    super();
    if (sampleRate !== 48000) this.port.postMessage({ warn: `sampleRate ${sampleRate}: RNNoise vuole 48000` });
    this.outFifo.pushZeros(FRAME);
    this.port.onmessage = (e: MessageEvent<Partial<MicWorkletParams>>) => {
      this.p = { ...this.p, ...e.data };
    };
  }

  private ensureRnnoise(): boolean {
    if (this.rnn) return true;
    try {
      const m = createRNNWasmModuleSync() as RnnoiseModule;
      this.rnn = m;
      this.st = m._rnnoise_create(0);
      this.inPtr = m._malloc(FRAME * 4);
      this.outPtr = m._malloc(FRAME * 4);
      return true;
    } catch (err) {
      this.port.postMessage({ warn: `RNNoise non disponibile: ${String(err)}` });
      this.p.rnnoise = false;
      return false;
    }
  }

  /** elabora un blocco da 480 campioni sul posto; restituisce la probabilità di voce */
  private denoise(f: Float32Array): number {
    const m = this.rnn!;
    const heap = m.HEAPF32;
    const i0 = this.inPtr >> 2;
    for (let i = 0; i < FRAME; i++) heap[i0 + i] = f[i]! * 32768;
    const vad = m._rnnoise_process_frame(this.st, this.outPtr, this.inPtr);
    const h = m.HEAPF32; // la memoria può essere cresciuta
    const o0 = this.outPtr >> 2;
    for (let i = 0; i < FRAME; i++) f[i] = h[o0 + i]! / 32768;
    return vad;
  }

  private processFrame() {
    const f = this.ring[this.ringIdx]!;
    this.inFifo.pop(f);

    let vad = 1;
    if (this.p.rnnoise && this.ensureRnnoise()) vad = this.denoise(f);

    let sum = 0;
    for (let i = 0; i < FRAME; i++) sum += f[i]! * f[i]!;
    const db = 10 * Math.log10(sum / FRAME + 1e-12);

    this.vadAvg = this.vadAvg * 0.6 + vad * 0.4;
    if (db < this.floor) this.floor += (db - this.floor) * 0.1;
    else if (vad < 0.3) this.floor += (db - this.floor) * 0.001;
    // apre solo se: sopra la soglia scelta, ben sopra il rumore della stanza (+10 dB) e (con RNNoise) è voce
    const candidate =
      db > this.p.thresholdDb && db > this.floor + 10 && (!this.p.rnnoise || this.vadAvg >= this.p.vadProb);
    this.hits = candidate ? this.hits + 1 : 0;
    const voice = candidate && (this.holdLeft > 0 || this.hits >= 2);
    const holdFrames = Math.ceil(this.p.holdMs / 10);
    if (voice) this.holdLeft = holdFrames;
    else if (this.holdLeft > 0) this.holdLeft--;
    const open = !this.p.gate || this.holdLeft > 0;

    // guadagno automatico: misura la voce solo quando è voce vera (non rumore, non silenzio)
    // e la porta piano verso -20 dBFS; cambia al massimo ~6 dB al secondo, quindi non «pompa»
    let agcTarget = 1;
    if (this.p.autoGain) {
      if (voice && this.vadAvg > 0.8) this.speechDb += (db - this.speechDb) * 0.02;
      const want = Math.max(-6, Math.min(18, -20 - this.speechDb));
      agcTarget = Math.pow(10, want / 20);
    }
    const agcStart = this.agcLin;
    this.agcLin += (agcTarget - this.agcLin) * 0.006;

    // pre-roll: la decisione presa ora vale per l'audio di PREROLL_FRAMES blocchi fa
    this.ringIdx = (this.ringIdx + 1) % this.ring.length;
    const out = this.ring[this.ringIdx]!; // il blocco più vecchio
    const target = open ? 1 : 0;
    // apertura in ~2 ms, chiusura in ~30 ms: niente click
    const attack = 1 - Math.exp(-1 / (0.002 * sampleRate));
    const release = 1 - Math.exp(-1 / (0.03 * sampleRate));
    const step = (this.agcLin - agcStart) / FRAME;
    for (let i = 0; i < FRAME; i++) {
      this.gain += (target - this.gain) * (target > this.gain ? attack : release);
      const v = out[i]! * this.gain * (agcStart + step * i);
      // limitatore morbido: niente distorsione se uno urla con tanto guadagno
      out[i] = v > 0.95 ? 0.95 + (v - 0.95) * 0.1 : v < -0.95 ? -0.95 + (v + 0.95) * 0.1 : v;
    }
    this.outFifo.push(out);

    this.lastReport = { db, vad, open, floor: this.floor, agc: Math.round(20 * Math.log10(this.agcLin) * 10) / 10 };
    if (++this.frameCount % this.reportEvery === 0) this.port.postMessage(this.lastReport);
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0];
    const output = outputs[0];
    if (!output) return true;
    const n = output[0]?.length ?? 128;
    if (input) this.inFifo.push(input);
    else this.inFifo.push(this.silence.length === n ? this.silence : (this.silence = new Float32Array(n)));
    while (this.inFifo.size >= FRAME) this.processFrame();
    const ch0 = output[0]!;
    if (this.outFifo.size >= n) this.outFifo.pop(ch0, n);
    else ch0.fill(0);
    for (let c = 1; c < output.length; c++) output[c]!.set(ch0);
    return true;
  }
}

registerProcessor('brusio-mic', BrusioMicProcessor);
