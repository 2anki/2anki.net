import crypto from 'node:crypto';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import AnkifyWebhookRouter from './AnkifyWebhookRouter';

const ENDPOINT = '/api/ankify/webhook/notion';
const SECRET = 'test-notion-webhook-secret';

function sign(body: string): string {
  return `sha256=${crypto.createHmac('sha256', SECRET).update(body).digest('hex')}`;
}

describe(`POST ${ENDPOINT}`, () => {
  const originalSecret = process.env.NOTION_WEBHOOK_SECRET;
  let server: http.Server;
  let url: string;

  beforeEach(async () => {
    process.env.NOTION_WEBHOOK_SECRET = SECRET;
    const app = express();
    app.use(AnkifyWebhookRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    url = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
    if (originalSecret === undefined) {
      delete process.env.NOTION_WEBHOOK_SECRET;
    } else {
      process.env.NOTION_WEBHOOK_SECRET = originalSecret;
    }
  });

  function post(body: string, signature: string = sign(body)) {
    return fetch(`${url}${ENDPOINT}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-notion-signature': signature,
      },
      body,
    });
  }

  it.each([
    ['signed with another secret', `sha256=${'0'.repeat(64)}`],
    ['made of non-hex characters', `sha256=${'z'.repeat(64)}`],
    ['the right length but not hex', 'g'.repeat(64)],
  ])('answers a signature %s with 401', async (_label, signature) => {
    const res = await post('{"page_id":"page-1"}', signature);

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ message: 'invalid signature' });
  });

  it('answers a signed body that is not JSON with 400', async () => {
    const res = await post('{"page_id":');

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ message: 'invalid JSON' });
  });

  it.each([
    ['null', 'null'],
    ['a list', '[]'],
    ['a number', '42'],
    ['a numeric page_id', '{"page_id":42}'],
    ['an entity without a string id', '{"entity":{"id":["page"]}}'],
    ['a null entity', '{"entity":null}'],
    ['an own __proto__ key', '{"__proto__":{"page_id":"page-1"}}'],
  ])('answers %s as having no actionable page', async (_label, body) => {
    const res = await post(body);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'no actionable page_id' });
  });

  it.each([
    ['an entity page id', '{"entity":{"id":"page-1","type":"page"}}'],
    ['a top-level page_id', '{"page_id":"page-1"}'],
  ])('accepts a signed body naming %s', async (_label, body) => {
    const res = await post(body);

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ message: 'accepted' });
  });
});
