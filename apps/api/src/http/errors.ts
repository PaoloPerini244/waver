import type { ErrorCode, ErrorResponse } from '@waver/shared';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';

/** Error esperado de la API: se responde con su código y mensaje tal cual. */
export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details: unknown;

  constructor(status: number, code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function send(
  res: Parameters<RequestHandler>[1],
  status: number,
  body: Omit<ErrorResponse['error'], 'requestId'>,
) {
  const requestId = String(res.req.id);
  const payload: ErrorResponse = { error: { ...body, requestId } };
  res.status(status).json(payload);
}

export const notFoundHandler: RequestHandler = (_req, res) => {
  send(res, 404, { code: 'NOT_FOUND', message: 'No encontrado' });
};

export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err instanceof AppError) {
    send(res, err.status, {
      code: err.code,
      message: err.message,
      ...(err.details !== undefined && { details: err.details }),
    });
    return;
  }
  if (err instanceof ZodError) {
    send(res, 422, {
      code: 'VALIDATION_ERROR',
      message: 'Datos inválidos',
      details: err.issues.map(({ path, message }) => ({ path, message })),
    });
    return;
  }
  // JSON mal formado o cuerpo demasiado grande (body-parser).
  const status = (err as { status?: unknown }).status;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    send(res, status, { code: 'BAD_REQUEST', message: 'Pedido inválido' });
    return;
  }
  req.log.error({ err }, 'error no controlado');
  send(res, 500, { code: 'INTERNAL_ERROR', message: 'Error interno del servidor' });
};
