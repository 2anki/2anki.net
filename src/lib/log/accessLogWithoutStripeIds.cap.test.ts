import type { AddressInfo } from 'node:net';
import express from 'express';
import morgan from 'morgan';

import {
  accessLogWithoutStripeIds,
  LOGGED_HEADER_MAX_LENGTH,
} from './accessLogWithoutStripeIds';

const FAKE_TOKEN = 'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';

async function logRequest(referer: string, userAgent: string): Promise<string> {
  const lines: string[] = [];
  const app = express();
  app.use(
    morgan(accessLogWithoutStripeIds, {
      stream: { write: (line: string) => lines.push(line) },
    })
  );
  app.get('/api/users/login', (_req, res) => {
    res.json({ ok: true });
  });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/api/users/login`, {
      headers: { referer, 'user-agent': userAgent },
    });
    await response.text();
    await vi.waitFor(() => expect(lines).toHaveLength(1));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  return lines.join('');
}

function overCapWithTail(start: string): string {
  return `${start.padEnd(LOGGED_HEADER_MAX_LENGTH + 10, 'a')}TAIL`;
}

describe('accessLogWithoutStripeIds header cap', () => {
  it('redacts the referrer before cutting it to the cap', async () => {
    const referer = overCapWithTail(
      `https://2anki.net/login?redirect=%2Fusers%2Fr%2F${FAKE_TOKEN}%3Fp%3D`
    );

    const line = await logRequest(referer, 'vitest');

    expect(line).toContain('%2Fusers%2Fr%2F<redacted>%3Fp%3D');
    expect(line).toContain('aTAIL"');
  });

  it('masks a JSON secret field in the referrer before cutting it to the cap', async () => {
    const longSecret = 'fAkEvAlUe'.repeat(300);
    const referer = `https://2anki.net/login?state=%7B%22password%22%3A%22${longSecret}%22%7DTAIL`;

    const line = await logRequest(referer, 'vitest');

    expect(line).toContain(
      '%22password%22%3A%22<redacted>%22%7DTAIL" "vitest"'
    );
    expect(line).not.toContain('fAkEvAlUe');
  });

  it('redacts the user agent before cutting it to the cap', async () => {
    const userAgent = overCapWithTail(
      `Mozilla/5.0 (from https://2anki.net/users/r/${FAKE_TOKEN}?p=`
    );

    const line = await logRequest('https://2anki.net/', userAgent);

    expect(line).not.toContain(FAKE_TOKEN);
    expect(line).toContain('/users/r/<redacted>?p=');
    expect(line).toContain('aTAIL"');
  });
});
