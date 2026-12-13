// Uscita audio: UN SOLO punto da cui esce tutto (voce dal server, voce in diretto, suoni, notifiche, stream),
// così il dispositivo scelto vale sempre e per tutto. Prima ogni parte aveva la sua uscita: uscendo e
// rientrando nel canale una tornava su quella predefinita anche con le cuffie ancora selezionate.
import { api } from './api';
import { useSettings } from './store';

type SinkContext = AudioContext & { setSinkId(id: string): Promise<void>; readonly sinkId: string };
type SinkElement = HTMLMediaElement & { setSinkId(id: string): Promise<void>; readonly sinkId: string };

/** Safari ha setSinkId sugli elementi, ma la voce di una chiamata esce comunque dall'uscita di sistema */
const isSafari = typeof navigator !== 'undefined' && /^((?!chrome|chromium|crios|android|edg|firefox|fxios).)*safari/i.test(navigator.userAgent);
/** Chrome/Edge: l'uscita si sceglie direttamente sul contesto audio */
export const sinkOnContext = typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;
const sinkOnElement = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype && !isSafari;
export const canPickOutput = sinkOnContext || sinkOnElement;

let ctx: AudioContext | null = null;
let bus: AudioNode | null = null;
const elements = new Set<HTMLMediaElement>();
/** il dispositivo scelto è scollegato: intanto si usa quello predefinito */
let missing = false;
let logged = '';

const chosen = () => {
  const id = canPickOutput ? useSettings.getState().settings.outputDeviceId : '';
  return !id || id === 'default' ? '' : id;
};

/** il contesto audio condiviso: non si chiude mai, così l'uscita scelta non si perde */
export function audio(): AudioContext {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    void applyOutput();
  }
  if (ctx.state !== 'running') void ctx.resume().catch(() => {});
  return ctx;
}

/** dove collegare quello che si deve sentire */
export function speakers(): AudioNode {
  const c = audio();
  if (sinkOnContext || !sinkOnElement) return c.destination;
  // Firefox: il contesto esce solo dall'uscita predefinita, quindi passo da un elemento audio che si può spostare
  if (!bus) {
    const dest = c.createMediaStreamDestination();
    const el = new Audio();
    el.srcObject = dest.stream;
    bindOutput(el);
    void el.play().catch(() => {});
    bus = dest;
  }
  return bus;
}

/**
 * Volume del singolo suono. Sopra il 100% passa da un limitatore: i suoni sono già livellati vicino al massimo e
 * alzandoli e basta gracchierebbero. Il volume di chi ascolta va messo DOPO, così resta sempre l'ultima parola sua.
 */
export function soundGain(c: AudioContext, out: AudioNode, gain: number): { input: AudioNode; set: (gain: number) => void } {
  const g = new GainNode(c);
  const lim = new DynamicsCompressorNode(c, { threshold: -3, knee: 0, ratio: 20, attack: 0.001, release: 0.1 });
  // il nodo aggiunge da sé 1,7 dB di recupero (con questi valori): li tolgo, a volume basso non deve cambiare nulla
  const undo = new GainNode(c, { gain: 0.82 });
  lim.connect(undo).connect(out);
  const set = (v: number) => {
    g.gain.value = v;
    g.disconnect();
    g.connect(v > 1 ? lim : out);
  };
  set(gain);
  return { input: g, set };
}

/** un elemento audio/video che deve seguire l'uscita scelta; restituisce la funzione per slegarlo */
export function bindOutput(el: HTMLMediaElement): () => void {
  elements.add(el);
  void sinkElement(el, missing ? '' : chosen());
  return () => void elements.delete(el);
}

async function sinkElement(el: HTMLMediaElement, id: string) {
  if (!sinkOnElement) return;
  const e = el as SinkElement;
  if (e.sinkId !== id) await e.setSinkId(id).catch((err) => console.warn('uscita audio (elemento)', String(err)));
}

async function sinkContext(id: string): Promise<boolean> {
  if (!ctx || !sinkOnContext) return true;
  const c = ctx as SinkContext;
  if (c.sinkId === id) return true;
  try {
    await c.setSinkId(id);
    return true;
  } catch (err) {
    console.warn('uscita audio', String(err));
    return false;
  }
}

async function isMissing(id: string): Promise<boolean> {
  const list = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? [];
  const outs = list.filter((d) => d.kind === 'audiooutput' && d.deviceId);
  // elenco vuoto = permesso del microfono non ancora dato: non vuol dire che manchi
  return outs.length > 0 && !outs.some((d) => d.deviceId === id);
}

let queue: Promise<void> = Promise.resolve();
/** porta tutto sull'uscita scelta (una richiesta alla volta: vince sempre l'ultima scelta) */
export function applyOutput(): Promise<void> {
  queue = queue.then(async () => {
    const id = chosen();
    missing = false;
    if (id) {
      // Aprendo il microfono le cuffie Bluetooth possono sparire un attimo dall'elenco: prima di passare alle
      // casse si riprova per circa un secondo e mezzo.
      for (let i = 0; i < 5; i++) {
        missing = await isMissing(id);
        if (!missing) break;
        await new Promise((ok) => setTimeout(ok, 350));
      }
    }
    const target = missing ? '' : id;
    const ok = await sinkContext(target);
    // nel registro del server solo il tipo di uscita (mai il nome): serve a capire chi sente dei salti
    const now = missing ? 'predefinita perché quella scelta è scollegata' : !ok ? 'scelta non accettata dal browser' : id ? 'quella scelta' : 'predefinita';
    if (ctx && now !== logged) {
      logged = now;
      void api.diag(`uscita: ${now}`);
    }
    await Promise.all([...elements].map((el) => sinkElement(el, target)));
  });
  return queue;
}

useSettings.subscribe((s, prev) => {
  if (s.settings.outputDeviceId !== prev.settings.outputDeviceId) void applyOutput();
});
// cuffie staccate o riattaccate: si passa alla predefinita e poi si torna a quelle scelte
let changeTimer: ReturnType<typeof setTimeout> | undefined;
if (typeof navigator !== 'undefined')
  navigator.mediaDevices?.addEventListener?.('devicechange', () => {
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => void applyOutput(), 300);
  });
