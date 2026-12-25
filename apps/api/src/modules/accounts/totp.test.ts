import { describe, expect, it } from 'vitest';
import { networkOf, describeDevice } from './devices.ts';
import {
  base32Decode,
  base32Encode,
  createSecretBox,
  matchTotp,
  newRecoveryCodes,
  normalizeRecoveryCode,
  stepAt,
  totpCode,
} from './totp.ts';

// Secreto de los vectores de prueba de la RFC 6238 (apéndice B, SHA1).
const rfcSecret = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP', () => {
  it('da los códigos de la RFC 6238 (últimos 6 dígitos)', () => {
    expect(totpCode(rfcSecret, stepAt(new Date(59_000)))).toBe('287082');
    expect(totpCode(rfcSecret, stepAt(new Date(1_111_111_109_000)))).toBe('081804');
    expect(totpCode(rfcSecret, stepAt(new Date(1_234_567_890_000)))).toBe('005924');
  });

  it('base32 ida y vuelta', () => {
    const bytes = Buffer.from('cualquier cosa');
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
  });

  it('acepta un paso de cada lado y no repite un código usado', () => {
    const now = new Date(1_700_000_000_000);
    const step = stepAt(now);
    expect(matchTotp(rfcSecret, totpCode(rfcSecret, step - 1), now, null)).toBe(step - 1);
    expect(matchTotp(rfcSecret, totpCode(rfcSecret, step + 1), now, null)).toBe(step + 1);
    expect(matchTotp(rfcSecret, totpCode(rfcSecret, step - 2), now, null)).toBeNull();
    expect(matchTotp(rfcSecret, totpCode(rfcSecret, step), now, step)).toBeNull();
    expect(matchTotp(rfcSecret, 'abcdef', now, null)).toBeNull();
  });

  it('cifra el secreto y detecta cambios', () => {
    const box = createSecretBox('k'.repeat(32));
    const sealed = box.seal(rfcSecret);
    expect(sealed).not.toContain(rfcSecret);
    expect(box.open(sealed)).toBe(rfcSecret);
    expect(() => createSecretBox('o'.repeat(32)).open(sealed)).toThrow();
  });

  it('códigos de recuperación únicos y tolerantes al formato', () => {
    const codes = newRecoveryCodes();
    expect(new Set(codes).size).toBe(10);
    expect(codes[0]).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
    expect(normalizeRecoveryCode(' abcde-fghij ')).toBe('ABCDEFGHIJ');
  });
});

describe('dispositivo y red', () => {
  it('recorta la IP a su red', () => {
    expect(networkOf('181.10.20.30')).toBe('181.10.20.0/24');
    expect(networkOf('::ffff:181.10.20.30')).toBe('181.10.20.0/24');
    expect(networkOf('2800:810:0042:1::5')).toBe('2800:810:42::/48');
    expect(networkOf('2800::1')).toBe('2800:0:0::/48');
    expect(networkOf(undefined)).toBeNull();
    expect(networkOf('nada')).toBeNull();
  });

  it('describe el navegador', () => {
    const ua =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
    expect(describeDevice(ua)).toBe('Chrome en Windows');
    expect(describeDevice(undefined)).toBe('desconocido');
  });
});
