import {
  DEMO_CODE_HEADER,
  demoAccessResponseSchema,
  demoChatResponseSchema,
  type DemoAccessResponse,
  type DemoChatRequest,
  type DemoChatResponse,
} from '@waver/shared';
import { ApiError, apiRequest } from './client.ts';

// Bot con permiso: el código de invitación vive en `localStorage` (y en memoria si el navegador no
// deja guardar). Si la API lo rechaza, se borra y `/probar` vuelve a pedirlo.

const KEY = 'waver.demoCode';
let memory: string | null = null;

export function getDemoCode(): string | null {
  try {
    return localStorage.getItem(KEY) ?? memory;
  } catch {
    return memory;
  }
}

export function setDemoCode(code: string | null): void {
  memory = code;
  try {
    if (code) localStorage.setItem(KEY, code);
    else localStorage.removeItem(KEY);
  } catch {
    // Sin almacenamiento: queda en memoria hasta recargar.
  }
}

export const isDemoCodeError = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.code.startsWith('DEMO_CODE_');

export function checkDemoCode(code: string): Promise<DemoAccessResponse> {
  return apiRequest('/demo/access', {
    method: 'POST',
    body: { code },
    schema: demoAccessResponseSchema,
  });
}

/** Un mensaje al bot: gasta uno de la invitación (va el código en `X-Demo-Code`). */
export function sendDemoChat(code: string, body: DemoChatRequest): Promise<DemoChatResponse> {
  return apiRequest('/demo/chat', {
    method: 'POST',
    body,
    schema: demoChatResponseSchema,
    headers: { [DEMO_CODE_HEADER]: code },
  });
}
