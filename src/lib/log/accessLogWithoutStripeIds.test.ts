import type { AddressInfo } from 'node:net';
import express from 'express';
import morgan from 'morgan';

import {
  accessLogWithoutStripeIds,
  LOGGED_HEADER_MAX_LENGTH,
} from './accessLogWithoutStripeIds';

async function logRequest(
  path: string,
  referer: string,
  userAgent = 'vitest'
): Promise<string> {
  const lines: string[] = [];
  const app = express();
  app.use(
    morgan(accessLogWithoutStripeIds, {
      stream: { write: (line: string) => lines.push(line) },
    })
  );
  app.get('/api/checkout/receipt', (_req, res) => {
    res.json({ ok: true });
  });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { referer, 'user-agent': userAgent },
    });
    await response.text();
    await vi.waitFor(() => expect(lines).toHaveLength(1));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  return lines.join('');
}

describe('accessLogWithoutStripeIds', () => {
  it('caps a long referrer and user agent before writing the line', async () => {
    const referer = `https://example.com/${'r'.repeat(6000)}`;
    const userAgent = 'u'.repeat(6000);

    const line = await logRequest('/api/upload/jobs', referer, userAgent);

    expect(line).toContain(
      `"${referer.slice(0, LOGGED_HEADER_MAX_LENGTH)}" "${userAgent.slice(0, LOGGED_HEADER_MAX_LENGTH)}"`
    );
    expect(line).not.toContain('r'.repeat(LOGGED_HEADER_MAX_LENGTH));
    expect(line).toContain('"GET /api/upload/jobs HTTP/1.1" 404');
  });

  it('writes the request line and referrer without the Checkout Session id', async () => {
    const line = await logRequest(
      '/api/checkout/receipt?session_id=cs_live_a1B2c3D4e5F6g7',
      'https://2anki.net/upload?pass_session=cs_live_h8I9j0K1l2M3n4'
    );

    expect(line).toContain(
      '"GET /api/checkout/receipt?session_id=<stripe_id> HTTP/1.1" 200'
    );
    expect(line).toContain(
      '"https://2anki.net/upload?pass_session=<stripe_id>"'
    );
    expect(line).not.toContain('cs_live_');
  });

  it('writes a referrer without the Checkout Session id nested in an encoded return URL', async () => {
    const line = await logRequest(
      '/api/checkout/receipt?ref=mcp',
      'https://2anki.net/login?redirect=%2Faccount%3Fcredits%3Dadded%26session_id%3Dcs_live_a1B2c3D4e5F6g7'
    );

    expect(line).toContain(
      '"https://2anki.net/login?redirect=%2Faccount%3Fcredits%3Dadded%26session_id%3D<stripe_id>"'
    );
    expect(line).not.toContain('cs_live_');
  });

  it('writes the request line without a Checkout Session id longer than 64 characters', async () => {
    const line = await logRequest(
      '/api/checkout/receipt?session_id=cs_live_a1B2c3D4e5a1B2c3D4e5a1B2c3D4e5a1B2c3D4e5a1B2c3D4e5a1B2c3D4e5a1B2c3D4e5',
      'https://2anki.net/upload'
    );

    expect(line).toContain(
      '"GET /api/checkout/receipt?session_id=<stripe_id> HTTP/1.1" 200'
    );
    expect(line).not.toContain('cs_live_');
  });

  it('writes a Notion app connect request without its challenge', async () => {
    const challenge = 'q7Jc0f3uV1x2y3z4A5B6C7D8E9F0a1b2c3d4e5f6g7h';

    const line = await logRequest(
      `/api/notion/get-notion-link?client=native&challenge=${challenge}`,
      'https://2anki.net/'
    );

    expect(line).toContain(
      '"GET /api/notion/get-notion-link?client=native&challenge=<redacted> HTTP/1.1"'
    );
    expect(line).not.toContain(challenge);
  });

  it('writes a Notion app connect callback without its one-time state', async () => {
    const state = 'q7Jc0f3uV1x2y3z4A5B6C7D8E9F0a1b2c3d4e5f6g7h';

    const line = await logRequest(
      `/api/notion/connect?code=abc&state=native%3A${state}`,
      'https://www.notion.so/'
    );

    expect(line).toContain(
      '"GET /api/notion/connect?code=<redacted>&state=native%3A<redacted> HTTP/1.1"'
    );
    expect(line).not.toContain(state);
  });

  it('writes a magic link sign-in without its token in the path or the referrer', async () => {
    const token = 'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';

    const line = await logRequest(
      `/api/users/magic/${token}`,
      `https://2anki.net/auth/magic?token=${token}&redirect=%2Fupload`
    );

    expect(line).toContain('"GET /api/users/magic/<redacted> HTTP/1.1"');
    expect(line).toContain(
      '"https://2anki.net/auth/magic?token=<redacted>&redirect=%2Fupload"'
    );
    expect(line).not.toContain(token);
  });

  it('writes a request without a password in its query or in a referrer encoded twice', async () => {
    const fakeValue = 'fAkEvAlUe0aB1cD2eF3gH4iJ5';

    const line = await logRequest(
      `/api/upload/jobs?password=${fakeValue}`,
      `https://2anki.net/login?redirect=%252Fupload%2526password%253D${fakeValue}`
    );

    expect(line).toContain(
      '"GET /api/upload/jobs?password=<redacted> HTTP/1.1"'
    );
    expect(line).toContain(
      '"https://2anki.net/login?redirect=%252Fupload%2526password%253D<redacted>"'
    );
    expect(line).not.toContain(fakeValue);
  });

  it('writes a request without a secret field in percent-encoded JSON in its query or its referrer', async () => {
    const fakeValue = 'fAkEvAlUe0aB1cD2eF3gH4iJ5';

    const line = await logRequest(
      `/api/upload/jobs?state=%7B%22password%22%3A%22${fakeValue}%22%7D`,
      `https://2anki.net/login?state=%257B%255C%2522secret%255C%2522%253A%255C%2522${fakeValue}%255C%2522%257D`
    );

    expect(line).toContain(
      '"GET /api/upload/jobs?state=%7B%22password%22%3A%22<redacted>%22%7D HTTP/1.1"'
    );
    expect(line).toContain(
      '"https://2anki.net/login?state=%257B%255C%2522secret%255C%2522%253A%255C%2522<redacted>%255C%2522%257D"'
    );
    expect(line).not.toContain(fakeValue);
  });

  it('writes a request without an email address in its query or its referrer', async () => {
    const line = await logRequest(
      '/api/upload/jobs?email=reader@example.com',
      'https://2anki.net/login?email=reader@example.com'
    );

    expect(line).toContain('"GET /api/upload/jobs?email=<email> HTTP/1.1"');
    expect(line).toContain('"https://2anki.net/login?email=<email>"');
  });

  it('writes a password reset page without its token', async () => {
    const token = 'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';

    const line = await logRequest(`/users/r/${token}`, 'https://mail.example/');

    expect(line).toContain('"GET /users/r/<redacted> HTTP/1.1"');
    expect(line).not.toContain(token);
  });

  it.each([
    ['//download/', 'https://2anki.net//download/'],
    ['/download//', 'https://2anki.net/download//'],
    ['/%2Fdownload%2F', 'https://2anki.net/%2Fdownload%2F'],
    ['//s/', 'https://2anki.net/s//'],
    ['/v//', 'https://2anki.net//v/'],
    ['/users//r/', 'https://2anki.net/users%2Fr%2F'],
    ['/%64ownload/', 'https://2anki.net/%44OWNLOAD/'],
    ['/v%2F', 'https://2anki.net/%56/'],
    ['/%61pi/%73hares/', 'https://2anki.net/API/%2573HARES/'],
  ])(
    'writes the request %s and the referrer %s without the token',
    async (requestPrefix, referrerPrefix) => {
      const token = 'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';

      const line = await logRequest(
        `${requestPrefix}${token}`,
        `${referrerPrefix}${token}`
      );

      expect(line).toContain(`"GET ${requestPrefix}<redacted> HTTP/1.1"`);
      expect(line).toContain(`"${referrerPrefix}<redacted>"`);
      expect(line).not.toContain(token);
    }
  );

  it('writes a referrer without a reset token encoded in its return address', async () => {
    const token = 'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';

    const line = await logRequest(
      '/api/users/login',
      `https://2anki.net/login?redirect=%252Fusers%252Fr%252F${token}&lang=en`
    );

    expect(line).toContain(
      '"https://2anki.net/login?redirect=%252Fusers%252Fr%252F<redacted>&lang=en"'
    );
    expect(line).not.toContain(token);
  });

  it('writes a long referrer without a token when the cap cuts an escape after it', async () => {
    const token = 'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';
    const start = `https://2anki.net/login?redirect=%2Fusers%2Fr%2F${token}%3Fp%3D`;
    const referer = `${start.padEnd(LOGGED_HEADER_MAX_LENGTH - 2, 'a')}%2Fmore`;

    const line = await logRequest('/api/users/login', referer);

    expect(line).toContain('%2Fusers%2Fr%2F<redacted>');
    expect(line).not.toContain(token);
  });

  it("writes a connector deck download without the deck's id", async () => {
    const objectId = '3f0c9a1e-7b2d-4c5e-9f80-1a2b3c4d5e6f';

    const line = await logRequest(
      `/api/mcp/decks/${objectId}/download`,
      `https://2anki.net/api/mcp/decks/${objectId}/download`
    );

    expect(line).toContain('"GET /api/mcp/decks/<redacted>/download HTTP/1.1"');
    expect(line).toContain(
      '"https://2anki.net/api/mcp/decks/<redacted>/download"'
    );
    expect(line).not.toContain(objectId);
  });

  it('writes a referrer without a connect challenge or deck id encoded twice in its return address', async () => {
    const challenge = 'q7Jc0f3uV1x2y3z4A5B6C7D8E9F0a1b2c3d4e5f6g7h';
    const objectId = '3f0c9a1e-7b2d-4c5e-9f80-1a2b3c4d5e6f';

    const line = await logRequest(
      '/api/users/login',
      `https://2anki.net/login?redirect=%252Fapi%252Fnotion%252Fget-notion-link%253Fchallenge%253D${challenge}%2526next%253D%25252Fapi%25252Fmcp%25252Fdecks%25252F${objectId}`
    );

    expect(line).toContain(
      '"https://2anki.net/login?redirect=%252Fapi%252Fnotion%252Fget-notion-link%253Fchallenge%253D<redacted>%2526next%253D%25252Fapi%25252Fmcp%25252Fdecks%25252F<redacted>"'
    );
    expect(line).not.toContain(challenge);
    expect(line).not.toContain(objectId);
  });

  it('writes a request without Stripe ids in the combined format', async () => {
    const line = await logRequest(
      '/api/checkout/receipt?ref=mcp',
      'https://2anki.net/pricing'
    );

    expect(line).toMatch(
      /^\S+ - - \[[^\]]+\] "GET \/api\/checkout\/receipt\?ref=mcp HTTP\/1\.1" 200 \d+ "https:\/\/2anki\.net\/pricing" "[^"]*"\n$/
    );
  });
});
