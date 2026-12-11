// Ponte verso l'app Windows (Tauri). Nel browser non fa nulla.
import { useApp } from './store';
import { setMuted } from './voice';

interface TauriGlobal {
  core: { invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> };
  event: { listen<T>(ev: string, cb: (e: { payload: T }) => void): Promise<() => void> };
}

const tauri = (): TauriGlobal | undefined => (window as unknown as { __TAURI__?: TauriGlobal }).__TAURI__;

export const isDesktop = () => !!tauri();

export interface DesktopInfo {
  version: string;
  autostart: boolean;
  updateStatus: string;
}

export const desktop = {
  info: () => tauri()!.core.invoke<DesktopInfo>('desktop_info'),
  setAutostart: (enabled: boolean) => tauri()!.core.invoke<boolean>('set_autostart', { enabled }),
  checkUpdates: () => tauri()!.core.invoke<string>('check_updates'),
  onUpdateStatus: (cb: (s: string) => void) => tauri()!.event.listen<string>('brusio-update-status', (e) => cb(e.payload)),
};

/** collega l'app desktop: stato "in chiamata" (per non aggiornare durante una chiamata) e muta dal tray */
export function initDesktop() {
  const t = tauri();
  if (!t) return;
  let last: boolean | null = null;
  useApp.subscribe((s) => {
    const inCall = s.conn === 'connected' || s.conn === 'connecting' || s.conn === 'reconnecting';
    if (inCall !== last) {
      last = inCall;
      void t.core.invoke('set_in_call', { inCall }).catch(() => {});
    }
  });
  void t.event.listen('brusio-toggle-mute', () => void setMuted(!useApp.getState().muted));
}

/**
 * Durante una chiamata tiene un Web Lock: il browser/WebView non "congela" la pagina
 * quando la finestra è nascosta nel tray.
 */
export function holdWakeLockDuringCalls() {
  if (!('locks' in navigator)) return;
  let release: (() => void) | null = null;
  useApp.subscribe((s) => {
    const inCall = s.conn !== 'idle' && s.conn !== 'error';
    if (inCall && !release) {
      void navigator.locks.request('brusio-chiamata', () => new Promise<void>((r) => (release = r)));
    } else if (!inCall && release) {
      release();
      release = null;
    }
  });
}
