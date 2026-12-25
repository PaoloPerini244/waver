import type { Request } from 'express';
import { z } from 'zod';
import { AppError } from './errors.ts';

const uuid = z.uuid();

/** Id de la ruta: si no es un uuid, no existe (404, igual que lo ajeno). */
export function idParam(req: Request, name: string): string {
  const parsed = uuid.safeParse(req.params[name]);
  if (!parsed.success) throw new AppError(404, 'NOT_FOUND', 'No encontrado');
  return parsed.data;
}
