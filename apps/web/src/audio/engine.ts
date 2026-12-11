// Motore del microfono: getUserMedia → passa-alto → guadagno → worklet (RNNoise + attivazione a voce)
// → compressore → MediaStreamTrack elaborata, che è quella pubblicata su LiveKit.
// La traccia elaborata resta la stessa anche se cambi microfono o filtri: niente ripubblicazione.
import workletUrl from './mic-worklet.ts?worker&url';
import type { MicWorkletParams, MicWorkletReport } from './mic-worklet';

export interface MicSettings {
  inputDeviceId: string;
  echoCancellation: boolean;
  autoGainControl: boolean;
  /** soppressione del rumore del browser (in alternativa o in aggiunta a RNNoise) */
  nativeNoiseSuppression: boolean;
  rnnoise: boolean;
  highpass: boolean;
  compressor: boolean;
  /** 0..2 */
  inputGain: number;
  thresholdDb: number;
  holdMs: number;
  /** guadagno automatico sulla voce (nel worklet) */
  autoVoiceGain: boolean;
}

export const defaultMicSettings: MicSettings = {
  inputDeviceId: 'default',
  echoCancellation: true,
  autoGainControl: true,
  nativeNoiseSuppression: false,
  rnnoise: true,
  highpass: true,
  compressor: true,
  inputGain: 1,
  thresholdDb: -50,
  holdMs: 300,
  autoVoiceGain: true,
};

type LevelListener = (r: MicWorkletReport) => void;

export class MicEngine {
  private ctx?: AudioContext;
  private raw?: MediaStream;
  private source?: MediaStreamAudioSourceNode;
  private hp?: BiquadFilterNode;
  private gainNode?: GainNode;
  private worklet?: AudioWorkletNode;
  private comp?: DynamicsCompressorNode;
  private makeup?: GainNode;
  private dest?: MediaStreamAudioDestinationNode;
  private monitorEl?: HTMLAudioElement;
  private listeners = new Set<LevelListener>();
  private s: MicSettings = { ...defaultMicSettings };
  private gateOn = true;
  private starting?: Promise<void>;
  /** il motore è acceso per questi motivi (canale, test): si spegne quando non ne resta nessuno */
  private holders = new Set<string>();

  get running() {
    return !!this.dest;
  }

  /** traccia elaborata da pubblicare */
  get track(): MediaStreamTrack | undefined {
    return this.dest?.stream.getAudioTracks()[0];
  }

  /** stato per la diagnostica (console: __brusioMic.debug()) */
  debug() {
    const t = this.raw?.getAudioTracks()[0];
    return {
      ctx: this.ctx?.state,
      sampleRate: this.ctx?.sampleRate,
      baseLatency: this.ctx?.baseLatency,
      track: t ? { label: t.label, readyState: t.readyState, muted: t.muted, settings: t.getSettings() } : null,
      holders: [...this.holders],
      settings: this.s,
    };
  }

  onLevel(fn: LevelListener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  async acquire(holder: string, settings: MicSettings) {
    this.holders.add(holder);
    this.s = { ...settings };
    if (!this.starting) this.starting = this.start();
    await this.starting;
  }

  async release(holder: string) {
    this.holders.delete(holder);
    if (this.holders.size === 0) await this.stop();
  }

  private async start() {
    try {
      await this.startInner();
    } catch (e) {
      await this.stop();
      throw e;
    }
  }

  private async startInner() {
    // sinkId 'none': il microfono non ha bisogno di casse/cuffie, così un'uscita audio che non risponde
    // (o che cambia) non blocca l'elaborazione. Dove non è supportato (Firefox) si ignora.
    const opts = { sampleRate: 48000, latencyHint: 'interactive', sinkId: { type: 'none' } } as AudioContextOptions;
    const ctx = new AudioContext(opts);
    this.ctx = ctx;
    await withTimeout(ctx.audioWorklet.addModule(workletUrl), 15_000, 'caricamento del filtro audio');
    this.hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 80, Q: 0.707 });
    this.gainNode = new GainNode(ctx, { gain: this.s.inputGain });
    this.worklet = new AudioWorkletNode(ctx, 'brusio-mic', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    this.worklet.port.onmessage = (e: MessageEvent<MicWorkletReport | { warn: string }>) => {
      if ('warn' in e.data) console.warn('[brusio-mic]', e.data.warn);
      else for (const l of this.listeners) l(e.data);
    };
    this.comp = new DynamicsCompressorNode(ctx, { threshold: -24, knee: 12, ratio: 3, attack: 0.005, release: 0.15 });
    this.makeup = new GainNode(ctx, { gain: 1.4 });
    this.dest = new MediaStreamAudioDestinationNode(ctx, { channelCount: 1 });
    await this.openMic();
    this.wire();
    this.sendParams();
    if (ctx.state !== 'running') await withTimeout(ctx.resume(), 5_000, 'avvio del motore audio');
  }

  private async stop() {
    this.starting = undefined;
    this.setMonitor(false);
    this.raw?.getTracks().forEach((t) => t.stop());
    this.raw = undefined;
    this.dest?.stream.getTracks().forEach((t) => t.stop());
    this.dest = undefined;
    await this.ctx?.close().catch(() => {});
    this.ctx = undefined;
  }

  private async openMic() {
    const s = this.s;
    this.raw?.getTracks().forEach((t) => t.stop());
    this.raw = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: s.inputDeviceId && s.inputDeviceId !== 'default' ? { exact: s.inputDeviceId } : undefined,
        echoCancellation: s.echoCancellation,
        autoGainControl: s.autoGainControl,
        noiseSuppression: s.nativeNoiseSuppression,
        channelCount: 1,
        sampleRate: 48000,
      },
    });
    this.source?.disconnect();
    this.source = new MediaStreamAudioSourceNode(this.ctx!, { mediaStream: this.raw });
  }

  /** collega la catena secondo i filtri accesi */
  private wire() {
    const nodes: AudioNode[] = [this.source!];
    if (this.s.highpass) nodes.push(this.hp!);
    nodes.push(this.gainNode!, this.worklet!);
    if (this.s.compressor) nodes.push(this.comp!, this.makeup!);
    nodes.push(this.dest!);
    for (const n of [this.source, this.hp, this.gainNode, this.worklet, this.comp, this.makeup]) n?.disconnect();
    for (let i = 0; i < nodes.length - 1; i++) nodes[i]!.connect(nodes[i + 1]!);
  }

  private sendParams() {
    const p: Partial<MicWorkletParams> = {
      rnnoise: this.s.rnnoise,
      thresholdDb: this.s.thresholdDb,
      holdMs: this.s.holdMs,
      gate: this.gateOn,
      autoGain: this.s.autoVoiceGain !== false,
    };
    this.worklet?.port.postMessage(p);
  }

  /** applica nuove impostazioni; riapre il microfono solo se serve */
  async update(next: MicSettings) {
    const prev = this.s;
    this.s = { ...next };
    if (!this.running) return;
    const reopen =
      prev.inputDeviceId !== next.inputDeviceId ||
      prev.echoCancellation !== next.echoCancellation ||
      prev.autoGainControl !== next.autoGainControl ||
      prev.nativeNoiseSuppression !== next.nativeNoiseSuppression;
    if (reopen) await this.openMic();
    if (reopen || prev.highpass !== next.highpass || prev.compressor !== next.compressor) this.wire();
    this.gainNode!.gain.setTargetAtTime(next.inputGain, this.ctx!.currentTime, 0.02);
    this.sendParams();
  }

  /** false = microfono sempre aperto (usato nel test per sentire anche ciò che il gate taglierebbe) */
  setGate(on: boolean) {
    this.gateOn = on;
    this.sendParams();
  }

  /** riascolto del microfono elaborato sull'uscita scelta */
  setMonitor(on: boolean, sinkId?: string) {
    if (!on) {
      if (this.monitorEl) {
        this.monitorEl.pause();
        this.monitorEl.srcObject = null;
        this.monitorEl = undefined;
      }
      return;
    }
    if (!this.dest) return;
    const el = this.monitorEl ?? new Audio();
    el.srcObject = this.dest.stream;
    const withSink = el as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    if (sinkId && withSink.setSinkId) void withSink.setSinkId(sinkId).catch(() => {});
    void el.play();
    this.monitorEl = el;
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what}: nessuna risposta dopo ${ms / 1000} s`)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

export const micEngine = new MicEngine();
(globalThis as unknown as { __brusioMic: MicEngine }).__brusioMic = micEngine;
