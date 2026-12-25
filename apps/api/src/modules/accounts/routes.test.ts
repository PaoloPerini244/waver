import { describe, expect, it } from 'vitest';
import { sessionCookieName, sessionCookieOptions } from './routes.ts';

describe('cookie de sesión', () => {
  it('en producción (https) usa el prefijo __Host- con Secure y Path=/', () => {
    const appUrl = 'https://waver.paoloperini.dev';
    expect(sessionCookieName(appUrl)).toBe('__Host-sid');
    expect(sessionCookieOptions(appUrl)).toMatchObject({ secure: true, path: '/', httpOnly: true });
    expect(sessionCookieOptions(appUrl)).not.toHaveProperty('domain');
  });

  it('en local (http) no puede llevar el prefijo: queda `sid`', () => {
    expect(sessionCookieName('http://localhost:5180')).toBe('sid');
    expect(sessionCookieOptions('http://localhost:5180').secure).toBe(false);
  });
});
