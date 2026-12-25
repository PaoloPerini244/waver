import { errorResponseSchema, type ErrorCode } from '@waver/shared';
import type { FormInstance } from 'antd';
import type { z } from 'zod';

/** Error de la API con su código y mensaje (ver 🔗 API › Reglas generales). */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode | 'NETWORK_ERROR';
  readonly details: unknown;

  constructor(status: number, code: ApiError['code'], message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type Issue = { path?: unknown[]; message?: string };

/** «Datos inválidos» solo no dice qué corregir: se le suman los motivos que manda la API. */
export function withIssues(message: string, details: unknown) {
  if (message !== 'Datos inválidos' || !Array.isArray(details)) return message;
  const reasons = new Set((details as Issue[]).flatMap((d) => (d.message ? [d.message] : [])));
  return reasons.size > 0 ? `${message}: ${[...reasons].join('. ')}` : message;
}

/** ¿Falló la red o el servidor? Entonces no se sabe si lo pedido existe: se ofrece reintentar. */
export const isTemporaryError = (error: unknown) =>
  !(error instanceof ApiError) || error.status === 0 || error.status === 429 || error.status >= 500;

interface RequestOptions<T> {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  schema?: z.ZodType<T>;
  headers?: Record<string, string>;
}

export async function apiRequest<T = void>(
  path: string,
  { method = 'GET', body, schema, headers }: RequestOptions<T> = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers: {
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'No hay conexión con el servidor. Probá de nuevo.');
  }
  if (!res.ok) {
    const parsed = errorResponseSchema.safeParse(await res.json().catch(() => null));
    if (parsed.success) {
      const { code, message, details } = parsed.data.error;
      throw new ApiError(res.status, code, withIssues(message, details), details);
    }
    throw new ApiError(res.status, 'INTERNAL_ERROR', 'Algo salió mal. Probá de nuevo.');
  }
  if (!schema) return undefined as T;
  // 204 sin cuerpo: lo decide el esquema (por ejemplo, uno `optional()`).
  return schema.parse(res.status === 204 ? undefined : await res.json());
}

/** Baja un archivo de la API pasando cabeceras (un enlace común no puede mandarlas). */
export async function downloadFile(
  path: string,
  filename: string,
  headers: Record<string, string>,
) {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, { headers });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'No hay conexión con el servidor. Probá de nuevo.');
  }
  if (!res.ok) throw new ApiError(res.status, 'INTERNAL_ERROR', 'No se pudo bajar el archivo.');
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Errores por campo que manda la API (`VALIDATION_ERROR`), para mostrarlos en el formulario.
 * `group`: objeto cuyos campos están sueltos en el formulario (`customer.phone` → `phone`).
 */
export function fieldErrorsOf(
  error: unknown,
  group?: string,
): { name: string; errors: string[] }[] {
  if (!(error instanceof ApiError) || !Array.isArray(error.details)) return [];
  return (error.details as Issue[]).flatMap(({ path = [], message }) => {
    const name = group !== undefined && path[0] === group ? path[1] : path[0];
    return typeof name === 'string' && message ? [{ name, errors: [message] }] : [];
  });
}

/**
 * Muestra en el formulario los errores por campo de la API. Devuelve si quedaron todos a la vista:
 * si alguno es de un campo que no está en el formulario, hay que mostrar el mensaje aparte.
 */
export function showFieldErrors<T>(
  form: Pick<FormInstance<T>, 'setFields' | 'getFieldError'>,
  error: unknown,
  group?: string,
): boolean {
  const fields = fieldErrorsOf(error, group);
  form.setFields(fields as Parameters<FormInstance<T>['setFields']>[0]);
  return (
    fields.length > 0 &&
    fields.every(
      ({ name }) =>
        form.getFieldError(name as Parameters<FormInstance<T>['getFieldError']>[0]).length > 0,
    )
  );
}

/** ¿El error es «tiene turnos futuros»? Ahí se ofrece reasignar en vez de mostrar el error. */
export const hasFutureBookings = (error: Error) =>
  error instanceof ApiError && error.code === 'HAS_FUTURE_BOOKINGS';
