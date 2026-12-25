import {
  bookingCustomerSchema,
  slugSchema,
  updateResourceInputSchema,
  updateServiceInputSchema,
} from '@waver/shared';
import { describe, expect, it } from 'vitest';

describe('cambios parciales', () => {
  it('no agregan valores por defecto a lo que no vino', () => {
    expect(updateServiceInputSchema.parse({ name: 'Corte' })).toEqual({ name: 'Corte' });
    expect(updateResourceInputSchema.parse({ name: 'Box 1' })).toEqual({ name: 'Box 1' });
  });

  it('el mail se recorta antes de validarlo y /entrar está reservado', () => {
    const customer = { name: 'Ana', email: ' Ana@Example.com ', phone: '351 555 0000' };
    expect(bookingCustomerSchema.parse(customer).email).toBe('ana@example.com');
    expect(slugSchema.safeParse('entrar').success).toBe(false);
  });
});
