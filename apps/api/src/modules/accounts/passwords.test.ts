import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createPwnedCheck, hashPassword, verifyPassword } from './passwords.ts';
import { hashToken, newToken } from './tokens.ts';

const logger = pino({ level: 'silent' });

describe('contraseñas', () => {
  it('guarda argon2id y verifica solo la contraseña correcta', async () => {
    const stored = await hashPassword('una clave larga');
    expect(stored.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(stored, 'una clave larga')).toBe(true);
    expect(await verifyPassword(stored, 'otra clave larga')).toBe(false);
  });

  it('un hash roto no verifica (y no explota)', async () => {
    expect(await verifyPassword('no-es-un-hash', 'x')).toBe(false);
  });
});

describe('createPwnedCheck', () => {
  // SHA-1 de "password": 5BAA6 1E4C9B93F3F0682250B6CF8331B7EE68FD8
  const respond = (body: string, status = 200) =>
    (() => Promise.resolve(new Response(body, { status }))) as typeof fetch;

  it('detecta una contraseña filtrada y manda solo el prefijo', async () => {
    let url = '';
    const fetchImpl = ((input: string) => {
      url = input;
      return Promise.resolve(new Response('1E4C9B93F3F0682250B6CF8331B7EE68FD8:3\r\nABC:0'));
    }) as typeof fetch;
    expect(await createPwnedCheck(logger, fetchImpl)('password')).toBe(true);
    expect(url).toBe('https://api.pwnedpasswords.com/range/5BAA6');
  });

  it('ignora las líneas de relleno (cantidad 0)', async () => {
    const check = createPwnedCheck(logger, respond('1E4C9B93F3F0682250B6CF8331B7EE68FD8:0'));
    expect(await check('password')).toBe(false);
  });

  it('si el servicio falla, acepta la contraseña', async () => {
    expect(await createPwnedCheck(logger, respond('', 503))('password')).toBe(false);
  });
});

describe('tokens', () => {
  it('son distintos cada vez y el hash depende del secreto', () => {
    const token = newToken();
    expect(token).not.toBe(newToken());
    expect(token.length).toBeGreaterThanOrEqual(43);
    expect(hashToken(token, 'a'.repeat(32))).not.toBe(hashToken(token, 'b'.repeat(32)));
    expect(hashToken(token, 'a'.repeat(32))).toBe(hashToken(token, 'a'.repeat(32)));
  });
});
