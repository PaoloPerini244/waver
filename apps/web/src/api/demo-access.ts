import {
  DEMO_CODE_HEADER,
  demoAccessResponseSchema,
  demoBusinessViewSchema,
  demoChatResponseSchema,
  type DemoAccessResponse,
  type DemoBusinessView,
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

/** Panel «Lo que ve el negocio»: la agenda real de la demo (no gasta mensajes). */
export function getDemoBusinessView(code: string, sessionId: string): Promise<DemoBusinessView> {
  return apiRequest(`/demo/business-view?sessionId=${encodeURIComponent(sessionId)}`, {
    schema: demoBusinessViewSchema,
    headers: { [DEMO_CODE_HEADER]: code },
  });
}

const SESSION_KEY = 'waver.botSession';

/** Una sesión por pestaña: el bot la usa para el historial y los turnos de la conversación. */
export function botSessionId(): string {
  try {
    const saved = sessionStorage.getItem(SESSION_KEY);
    if (saved) return saved;
    const id = crypto.randomUUID();
    sessionStorage.setItem(SESSION_KEY, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

/** Clave del panel «Lo que ve el negocio» (se refresca después de cada respuesta del bot). */
export const businessViewKey = (session: string) => ['demo-business-view', session] as const;
