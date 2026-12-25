import type { Me, Settings, UpdateSettingsInput } from '@waver/shared';
import type { FormRule } from 'antd';
import type { z } from 'zod';

/** Regla de Form de antd a partir de un esquema Zod de `@waver/shared`. */
export function zodRule(schema: z.ZodType): FormRule {
  return {
    validator: (_rule, value: unknown) => {
      const result = schema.safeParse(value ?? '');
      return result.success
        ? Promise.resolve()
        : Promise.reject(new Error(result.error.issues[0]?.message ?? 'Dato inválido'));
    },
  };
}

/**
 * Reglas de reserva a guardar: el alias o el CBU vaciados van como `null`. Con «Sin pago» esos
 * campos no están en el formulario y no se mandan, así la API conserva los que ya estaban.
 */
export function settingsInput(values: Partial<Settings>): UpdateSettingsInput {
  const { transferAlias, transferCbu, ...rest } = values;
  return {
    ...rest,
    ...(transferAlias !== undefined && { transferAlias: transferAlias || null }),
    ...(transferCbu !== undefined && { transferCbu: transferCbu || null }),
  };
}

/** Solo rutas internas (evita redirigir a otro sitio con `?next=`). */
export function safeNext(next: string | null, fallback = '/cuenta') {
  return next?.startsWith('/') && !next.startsWith('//') ? next : fallback;
}

/** Adónde ir al entrar: con un solo negocio, directo a su panel; si no, a la cuenta. */
export function homePath(me: Pick<Me, 'businesses'> | null | undefined) {
  const [only, ...rest] = me?.businesses ?? [];
  return only && rest.length === 0 ? `/panel/${only.businessId}` : '/cuenta';
}

/** Enlace público completo del negocio, el que se pega en Instagram o donde sea. */
export function publicUrl(slug: string, origin = window.location.origin) {
  return `${origin}/${slug}`;
}

/** `paolo@gmail.com` → `pa•••@gmail.com`: alcanza para reconocerlo sin mostrarlo entero. */
export function maskEmail(email: string) {
  const [user = '', domain = ''] = email.split('@');
  return `${user.slice(0, Math.min(2, Math.max(1, user.length - 1)))}•••@${domain}`;
}
