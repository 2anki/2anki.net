import type { AddressInfo } from 'node:net';
import express from 'express';
import morgan from 'morgan';

import { accessLogWithoutStripeIds } from './accessLogWithoutStripeIds';

const FAKE_VALUE = 'xfAkEvAlUe0aB1cD2eF3';
const COMBINED_LINE_TAIL =
  /\[\d{2}\/\w{3}\/\d{4}:\d{2}:\d{2}:\d{2} \+0000\] "GET [^"]* HTTP\/1\.1" 404 \d+ "https:\/\/2anki\.net\/pricing" "field-bounds-agent"\n$/;

async function logRequest(
  path: string,
  headers: Record<string, string> = {}
): Promise<string> {
  const lines: string[] = [];
  const app = express();
  app.set('trust proxy', 1);
  app.use(
    morgan(accessLogWithoutStripeIds, {
      stream: { write: (line: string) => lines.push(line) },
    })
  );
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: {
        referer: 'https://2anki.net/pricing',
        'user-agent': 'field-bounds-agent',
        ...headers,
      },
    });
    await response.text();
    await vi.waitFor(() => expect(lines).toHaveLength(1));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  return lines.join('');
}

describe('accessLogWithoutStripeIds field bounds', () => {
  it('keeps the date, status and user agent when the url holds an unterminated JSON secret', async () => {
    const line = await logRequest(
      `/api/upload/jobs?state=%22token%22:%22${FAKE_VALUE}`
    );

    expect(line).toMatch(COMBINED_LINE_TAIL);
    expect(line).toContain(
      '"GET /api/upload/jobs?state=%22token%22:%22<redacted> HTTP/1.1" 404'
    );
    expect(line).not.toContain(FAKE_VALUE);
  });

  it('keeps the date, status and user agent when the Basic auth username holds an unterminated JSON secret', async () => {
    const credentials = Buffer.from(
      `%22token%22%3A%22${FAKE_VALUE}:pw`
    ).toString('base64');

    const line = await logRequest('/api/upload/jobs', {
      authorization: `Basic ${credentials}`,
    });

    expect(line).toMatch(COMBINED_LINE_TAIL);
    expect(line).toMatch(/^\S+ - %22token%22%3A%22<redacted> \[/);
    expect(line).toContain('"GET /api/upload/jobs HTTP/1.1" 404');
    expect(line).not.toContain(FAKE_VALUE);
  });

  it('writes a Basic auth username without an email address or a Stripe id', async () => {
    const credentials = Buffer.from(
      'reader@example.com cus_a1B2c3D4e5F6g7:pw'
    ).toString('base64');

    const line = await logRequest('/api/upload/jobs', {
      authorization: `Basic ${credentials}`,
    });

    expect(line).toMatch(/^\S+ - <email> <stripe_id> \[/);
    expect(line).toMatch(COMBINED_LINE_TAIL);
  });

  it('keeps the rest of the line when the forwarded client address holds an unterminated JSON secret', async () => {
    const line = await logRequest('/api/upload/jobs', {
      'x-forwarded-for': `%22token%22%3A%22${FAKE_VALUE}`,
    });

    expect(line).toMatch(COMBINED_LINE_TAIL);
    expect(line).not.toContain(FAKE_VALUE);
  });
});
