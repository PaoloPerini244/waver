import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import {
  createGmailApiSender,
  createMemoryMailSender,
  createResendSender,
  skipDemoMails,
} from './mail.ts';

describe('skipDemoMails', () => {
  it('no manda los mails a direcciones de la demo, sí los demás', async () => {
    const memory = createMemoryMailSender();
    const sender = skipDemoMails(memory, pino({ level: 'silent' }));
    const mail = { subject: 'Hola', text: 'hola', html: '<p>hola</p>' };
    await sender.send({ ...mail, to: 'Cliente@Demo.Waver' });
    await sender.send({ ...mail, to: 'persona@example.com' });
    expect(memory.sent.map((sent) => sent.to)).toEqual(['persona@example.com']);
  });
});

describe('createGmailApiSender', () => {
  const options = {
    clientId: 'cid',
    clientSecret: 'csecret',
    refreshToken: '1//refresh',
    from: 'Waver <waverop244@gmail.com>',
  };
  const mail = {
    to: 'persona@example.com',
    subject: 'Verificá tu mail',
    text: 'hola',
    html: '<p>hola</p>',
  };

  function fakeFetch(sendStatus = 200) {
    return vi.fn((...[url]: Parameters<typeof fetch>) =>
      Promise.resolve(
        String(url).includes('oauth2')
          ? Response.json({ access_token: 'token-1', expires_in: 3600 })
          : new Response('{}', { status: sendStatus }),
      ),
    );
  }

  it('pide el token una sola vez y manda el mensaje en base64url', async () => {
    const fetchFn = fakeFetch();
    const sender = createGmailApiSender(options, fetchFn as typeof fetch);
    await sender.send(mail);
    await sender.send(mail);

    const urls = fetchFn.mock.calls.map(([url]) => String(url));
    expect(urls.filter((url) => url.includes('oauth2'))).toHaveLength(1);
    expect(urls.filter((url) => url.includes('messages/send'))).toHaveLength(2);

    const tokenBody = fetchFn.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(tokenBody.get('grant_type')).toBe('refresh_token');
    expect(tokenBody.get('refresh_token')).toBe('1//refresh');

    const sendInit = fetchFn.mock.calls[1]?.[1];
    expect(new Headers(sendInit?.headers).get('authorization')).toBe('Bearer token-1');
    const { raw } = JSON.parse(String(sendInit?.body)) as { raw: string };
    expect(raw).not.toMatch(/[+/=]/);
    const message = Buffer.from(raw, 'base64url').toString('utf8');
    expect(message).toContain('To: persona@example.com');
    expect(message).toContain('Subject:');
    expect(message).toContain('From: Waver <waverop244@gmail.com>');
  });

  it('falla si Gmail no acepta el mail', async () => {
    const sender = createGmailApiSender(options, fakeFetch(403) as typeof fetch);
    await expect(sender.send(mail)).rejects.toThrow(/403/);
  });

  it('falla si no puede renovar el token', async () => {
    const fetchFn = vi.fn(() => Promise.resolve(new Response('invalid_grant', { status: 400 })));
    const sender = createGmailApiSender(options, fetchFn as typeof fetch);
    await expect(sender.send(mail)).rejects.toThrow(/token \(400\)/);
  });
});

describe('createResendSender', () => {
  const mail = {
    to: 'persona@example.com',
    subject: 'Confirmá tu mail',
    text: 'hola',
    html: '<p>hola</p>',
  };
  const from = 'Waver <no-reply@waver.paoloperini.dev>';

  it('manda el mail en JSON con la clave y el Reply-To', async () => {
    const fetchFn = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ id: 'email-1' })));
    const sender = createResendSender(
      { apiKey: 're_test', from, replyTo: 'waverop244@gmail.com' },
      fetchFn,
    );
    await sender.send(mail);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('https://api.resend.com/emails');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer re_test');
    expect(JSON.parse(String(init?.body))).toEqual({
      from,
      to: ['persona@example.com'],
      subject: 'Confirmá tu mail',
      text: 'hola',
      html: '<p>hola</p>',
      reply_to: 'waverop244@gmail.com',
    });
  });

  it('sin Reply-To no lo manda', async () => {
    const fetchFn = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ id: 'email-1' })));
    await createResendSender({ apiKey: 're_test', from }, fetchFn).send(mail);
    expect(JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body))).not.toHaveProperty('reply_to');
  });

  it('falla si Resend no acepta el mail', async () => {
    const fetchFn = vi.fn(() =>
      Promise.resolve(new Response('{"message":"domain not verified"}', { status: 403 })),
    );
    await expect(
      createResendSender({ apiKey: 're_test', from }, fetchFn).send(mail),
    ).rejects.toThrow(/Resend.*403.*domain not verified/);
  });
});
