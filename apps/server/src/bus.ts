// Avvisi verso tutti i client collegati al flusso SSE (oltre alle presenze).
import type { ServerEvent } from '@brusio/shared';

type Fn = (ev: ServerEvent) => void;
const listeners = new Set<Fn>();

export const bus = {
  on(fn: Fn) {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  emit(ev: ServerEvent) {
    for (const l of listeners) l(ev);
  },
};
