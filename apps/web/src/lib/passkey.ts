// Passkey nel browser/WebView (WebAuthn tramite @simplewebauthn/browser)
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import type { Me } from '@brusio/shared';
import { api, ApiError } from './api';

export const passkeysSupported = () => browserSupportsWebAuthn();

export async function loginWithPasskey(): Promise<Me> {
  const { flowId, options } = await api.loginOptions();
  const resp = await startAuthentication({ optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON });
  return api.loginVerify(flowId, resp);
}

export async function registerFromInvite(token: string, displayName: string): Promise<Me> {
  const { flowId, options } = await api.inviteOptions(token, displayName);
  const resp = await startRegistration({ optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON });
  return api.inviteVerify(token, flowId, resp);
}

export async function addPasskey(): Promise<void> {
  const { flowId, options } = await api.addPasskeyOptions();
  const resp = await startRegistration({ optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON });
  await api.addPasskeyVerify(flowId, resp);
}

/** messaggio leggibile per gli errori di passkey */
export function passkeyError(e: unknown): string {
  const name = (e as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'AbortError') return 'Operazione annullata o scaduta. Riprova.';
  if (name === 'InvalidStateError') return 'Questo dispositivo ha già una passkey per Brusio.';
  if (e instanceof ApiError) {
    const map: Record<string, string> = {
      passkey_sconosciuta: 'Questa passkey non è registrata su Brusio (forse è stata eliminata).',
      utente_bloccato: "Il tuo account è bloccato: chiedi all'admin.",
      invito_scaduto: 'Il link d’invito è scaduto: chiedine uno nuovo.',
      invito_esaurito: 'Il link d’invito è già stato usato.',
      invito_revocato: 'Il link d’invito è stato annullato.',
      nome_non_valido: 'Il nome deve avere da 2 a 32 caratteri.',
      sessione_scaduta: 'Ci hai messo troppo: riprova.',
    };
    if (map[e.code]) return map[e.code]!;
    if (e.status === 429) return 'Troppi tentativi: riprova tra qualche minuto.';
  }
  return 'Qualcosa non ha funzionato. Riprova.';
}
