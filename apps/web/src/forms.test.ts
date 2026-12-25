import { emailSchema } from '@waver/shared';
import { describe, expect, it } from 'vitest';
import { homePath, maskEmail, publicUrl, settingsInput, zodRule } from './forms.ts';

type Validator = (rule: unknown, value: unknown) => Promise<void>;
const validate = (value: unknown) =>
  (zodRule(emailSchema) as { validator: Validator }).validator({}, value);

describe('zodRule', () => {
  it('acepta un valor válido', async () => {
    await expect(validate(' Ana@Example.com ')).resolves.toBeUndefined();
  });

  it('rechaza con el mensaje del esquema', async () => {
    await expect(validate('no-es-mail')).rejects.toThrow('Ingresá un mail válido');
  });

  it('trata un campo vacío como texto vacío', async () => {
    await expect(validate(undefined)).rejects.toThrow();
  });
});

describe('maskEmail', () => {
  it('deja ver el principio y el dominio', () => {
    expect(maskEmail('paolo@gmail.com')).toBe('pa•••@gmail.com');
  });

  it('con un usuario corto muestra una letra', () => {
    expect(maskEmail('ab@x.com')).toBe('a•••@x.com');
    expect(maskEmail('a@x.com')).toBe('a•••@x.com');
  });
});

describe('homePath', () => {
  const business = (id: string) => ({ businessId: id, name: id, slug: id, role: 'ADMIN' as const });

  it('con un solo negocio va directo a su panel', () => {
    expect(homePath({ businesses: [business('b1')] })).toBe('/panel/b1');
  });
  it('sin negocios o con varios va a la cuenta', () => {
    expect(homePath({ businesses: [] })).toBe('/cuenta');
    expect(homePath({ businesses: [business('b1'), business('b2')] })).toBe('/cuenta');
    expect(homePath(null)).toBe('/cuenta');
  });
});

describe('publicUrl', () => {
  it('arma el enlace completo con el dominio', () => {
    expect(publicUrl('cuadrado', 'https://waver.paoloperini.dev')).toBe(
      'https://waver.paoloperini.dev/cuadrado',
    );
  });
});

describe('settingsInput', () => {
  it('con «Sin pago» no manda el alias ni el CBU, así se conservan', () => {
    expect(settingsInput({ paymentMode: 'NONE' })).toEqual({ paymentMode: 'NONE' });
  });
  it('un alias vaciado va como null', () => {
    expect(
      settingsInput({ paymentMode: 'FULL', transferAlias: '', transferCbu: '0'.repeat(22) }),
    ).toEqual({ paymentMode: 'FULL', transferAlias: null, transferCbu: '0'.repeat(22) });
  });
});
