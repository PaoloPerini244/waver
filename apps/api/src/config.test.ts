import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.ts';

const base = {
  APP_URL: 'http://localhost:5180',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/turnok',
  DATABASE_URL_DIRECT: 'postgresql://user:pass@localhost:5432/turnok',
  SESSION_SECRET: 'x'.repeat(32),
  CRON_SECRET: 'y'.repeat(32),
};

describe('loadConfig', () => {
  it('acepta la configuración mínima de desarrollo y completa los valores por defecto', () => {
    const config = loadConfig(base);
    expect(config.NODE_ENV).toBe('development');
    expect(config.PORT).toBe(3100);
    expect(config.MAIL_PROVIDER).toBe('ethereal');
    expect(config.S3_ENDPOINT).toBeUndefined();
  });

  it('lee PLATFORM_ADMINS como lista de mails en minúsculas (vacía si no está)', () => {
    expect(loadConfig(base).PLATFORM_ADMINS).toEqual([]);
    expect(
      loadConfig({ ...base, PLATFORM_ADMINS: ' Yo@Example.com, otra@example.com ,' })
        .PLATFORM_ADMINS,
    ).toEqual(['yo@example.com', 'otra@example.com']);
    expect(() => loadConfig({ ...base, PLATFORM_ADMINS: 'no-es-un-mail' })).toThrow(
      /PLATFORM_ADMINS/,
    );
  });

  it('falla si falta la base o un secreto es corto', () => {
    expect(() => loadConfig({ ...base, DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...base, SESSION_SECRET: 'corto' })).toThrow(/SESSION_SECRET/);
  });

  it('rechaza una URL de base que no es de Postgres', () => {
    expect(() => loadConfig({ ...base, DATABASE_URL: 'mysql://localhost/db' })).toThrow(
      /DATABASE_URL/,
    );
  });

  it('en producción exige el secreto del proxy, mail y almacenamiento', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow(
      /PROXY_SECRET[\s\S]*SMTP_USER[\s\S]*S3_/,
    );
  });

  it('falla cerrado: https exige producción y producción exige Gmail', () => {
    expect(() => loadConfig({ ...base, APP_URL: 'https://turnok.example' })).toThrow(/NODE_ENV/);
    expect(() =>
      loadConfig({ ...base, NODE_ENV: 'production', MAIL_PROVIDER: 'ethereal' }),
    ).toThrow(/MAIL_PROVIDER/);
  });

  it('gmail-api exige sus tres claves y no las de SMTP', () => {
    const prod = {
      ...base,
      NODE_ENV: 'production',
      PROXY_SECRET: 'p'.repeat(32),
      MFA_KEY: 'm'.repeat(32),
      S3_ENDPOINT: 'https://s3.example',
      S3_REGION: 'us-east-1',
      S3_ACCESS_KEY_ID: 'id',
      S3_SECRET_ACCESS_KEY: 'secret',
      S3_BUCKET_PUBLIC: 'pub',
      S3_BUCKET_PRIVATE: 'priv',
      S3_PUBLIC_BASE_URL: 'https://files.example',
      MAIL_PROVIDER: 'gmail-api',
    };
    expect(() => loadConfig(prod)).toThrow(/GMAIL_CLIENT_ID[\s\S]*GMAIL_REFRESH_TOKEN/);
    expect(() => loadConfig(prod)).not.toThrow(/SMTP_USER/);
    const config = loadConfig({
      ...prod,
      GMAIL_CLIENT_ID: 'cid',
      GMAIL_CLIENT_SECRET: 'csecret',
      GMAIL_REFRESH_TOKEN: '1//refresh',
    });
    expect(config.MAIL_PROVIDER).toBe('gmail-api');
  });

  it('resend exige RESEND_API_KEY y no las de SMTP ni Gmail', () => {
    const prod = {
      ...base,
      NODE_ENV: 'production',
      PROXY_SECRET: 'p'.repeat(32),
      MFA_KEY: 'm'.repeat(32),
      S3_ENDPOINT: 'https://s3.example',
      S3_REGION: 'us-east-1',
      S3_ACCESS_KEY_ID: 'id',
      S3_SECRET_ACCESS_KEY: 'secret',
      S3_BUCKET_PUBLIC: 'pub',
      S3_BUCKET_PRIVATE: 'priv',
      S3_PUBLIC_BASE_URL: 'https://files.example',
      MAIL_PROVIDER: 'resend',
    };
    expect(() => loadConfig(prod)).toThrow(/RESEND_API_KEY/);
    expect(() => loadConfig(prod)).not.toThrow(/SMTP_USER|GMAIL_CLIENT_ID/);
    expect(() =>
      loadConfig({ ...prod, RESEND_API_KEY: 're_x', MAIL_REPLY_TO: 'no-es-mail' }),
    ).toThrow(/MAIL_REPLY_TO/);
    const config = loadConfig({ ...prod, RESEND_API_KEY: 're_x', MAIL_REPLY_TO: 'a@b.com' });
    expect(config.MAIL_PROVIDER).toBe('resend');
  });

  it('si se carga una variable de S3, exige todas', () => {
    expect(() => loadConfig({ ...base, S3_ENDPOINT: 'https://s3.example' })).toThrow(
      /S3_BUCKET_PRIVATE/,
    );
  });
});
