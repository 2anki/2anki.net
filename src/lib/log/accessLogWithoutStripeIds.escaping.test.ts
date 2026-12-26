import type { AddressInfo } from 'node:net';
import express from 'express';
import morgan from 'morgan';

import { accessLogWithoutStripeIds } from './accessLogWithoutStripeIds';

async function logRequest(
  path: string,
  headers: Record<string, string> = {}
): Promise<string> {
  const lines: string[] = [];
  const app = express();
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
      headers: { 'user-agent': 'escaping-agent', ...headers },
    });
    await response.text();
    await vi.waitFor(() => expect(lines).toHaveLength(1));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  return lines.join('');
}

describe('accessLogWithoutStripeIds escaping', () => {
  it('writes no morgan deprecation warning', async () => {
    const stderr = vi.spyOn(process.stderr, 'write');
    let written: string;
    try {
      await logRequest('/api/upload/jobs');
      written = stderr.mock.calls.map(([chunk]) => String(chunk)).join('');
    } finally {
      stderr.mockRestore();
    }

    expect(written).not.toContain('morgan deprecated');
  });

  it('escapes line breaks and separators in a Basic auth username', async () => {
    const credentials = Buffer.from(
      'a\r\n1.2.3.4 - - [x] "GET /fake" 200\u2028q:pw'
    ).toString('base64');

    const line = await logRequest('/api/upload/jobs', {
      authorization: `Basic ${credentials}`,
    });

    expect(line).toContain('a\\r\\n1.2.3.4');
    expect(line).toContain('\\u2028');
    expect(line.match(/\n/g)).toEqual(['\n']);
    expect(line.endsWith('\n')).toBe(true);
  });

  it('escapes a quote left after a masked Basic auth username', async () => {
    const credentials = Buffer.from('?token=a" 200 x:pw').toString('base64');

    const line = await logRequest('/api/upload/jobs', {
      authorization: `Basic ${credentials}`,
    });

    expect(line).toMatch(/^\S+ - \?token=<redacted>\\" 200 x \[/);
  });
});
