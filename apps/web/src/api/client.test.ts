import { describe, expect, it } from 'vitest';
import {
  ApiError,
  fieldErrorsOf,
  isTemporaryError,
  showFieldErrors,
  withIssues,
} from './client.ts';

const invalid = (...details: { path: string[]; message: string }[]) =>
  new ApiError(422, 'VALIDATION_ERROR', 'Datos inválidos', details);

/** Como el formulario de antd: solo guarda los errores de los campos que tiene. */
function fakeForm(names: string[]) {
  const errors: Record<string, string[]> = {};
  return {
    setFields: (fields: { name: unknown; errors?: string[] | undefined }[]) => {
      for (const f of fields) {
        if (names.includes(f.name as string)) errors[f.name as string] = f.errors ?? [];
      }
    },
    getFieldError: (name: unknown) => errors[name as string] ?? [],
  };
}

describe('showFieldErrors', () => {
  it('avisa si un error quedó en un campo que no está en el formulario', () => {
    const error = invalid({ path: ['endsAt'], message: 'El fin va después' });
    expect(showFieldErrors(fakeForm(['endsAt']), error)).toBe(true);
    expect(showFieldErrors(fakeForm(['range']), error)).toBe(false);
  });

  it('saca los campos de adentro de un grupo', () => {
    const error = invalid({ path: ['customer', 'phone'], message: 'Poné un teléfono' });
    expect(fieldErrorsOf(error, 'customer')).toEqual([
      { name: 'phone', errors: ['Poné un teléfono'] },
    ]);
  });
});

describe('withIssues', () => {
  it('suma los motivos solo al mensaje genérico', () => {
    const details = [{ path: ['a'], message: 'Falta el alias' }];
    expect(withIssues('Datos inválidos', details)).toBe('Datos inválidos: Falta el alias');
    expect(withIssues('Ese horario no está disponible', details)).toBe(
      'Ese horario no está disponible',
    );
    expect(withIssues('Datos inválidos', undefined)).toBe('Datos inválidos');
  });
});

describe('isTemporaryError', () => {
  it('separa la red y el servidor de un «no existe»', () => {
    expect(isTemporaryError(new ApiError(0, 'NETWORK_ERROR', ''))).toBe(true);
    expect(isTemporaryError(new ApiError(503, 'INTERNAL_ERROR', ''))).toBe(true);
    expect(isTemporaryError(new ApiError(404, 'NOT_FOUND', ''))).toBe(false);
  });
});
