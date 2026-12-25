import type { MemberRole } from '@waver/shared';
import { App } from 'antd';
import { useOutletContext } from 'react-router';

export interface PanelContext {
  businessId: string;
  role: MemberRole;
  /** Recurso del empleado (ve y bloquea solo el suyo). */
  resourceId: string | null;
  isAdmin: boolean;
}

export const usePanel = () => useOutletContext<PanelContext>();

/** Avisos de las acciones del panel: éxito o el mensaje de la API. */
export function useNotify() {
  const { message } = App.useApp();
  return {
    ok: (text: string) => () => void message.success(text),
    fail: (error: Error) => void message.error(error.message),
  };
}

export const pesos = (cents: number) =>
  (cents / 100).toLocaleString('es-AR', { style: 'currency', currency: 'ARS' });
