import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const { tables } = vi.hoisted(() => ({
  tables: new Map<string, Record<string, unknown>>(),
}));

vi.mock('@aws-sdk/client-s3', async (importActual) => {
  const actual = await importActual<typeof import('@aws-sdk/client-s3')>();
  class NoopS3Client {
    async send() {
      return {};
    }
  }
  return { ...actual, S3Client: NoopS3Client };
});

vi.mock('../../data_layer', () => {
  const builder = (table: string) => {
    const query = {
      where: () => query,
      select: () => query,
      first: () => Promise.resolve(tables.get(table)),
    };
    return query;
  };
  const database = Object.assign((table: string) => builder(table), {
    table: (table: string) => builder(table),
  });
  return { getDatabase: () => database };
});

import McpRouter from '../McpRouter';
import UploadService from '../../services/UploadService';
import { hashSecret } from '../../services/mcp/oauth/tokens';
import { defaultJsonBody } from '../middleware/jsonBodyLimits';

const TOKEN = 'ownerless-access-token';

async function postToolCall(): Promise<Response> {
  const app = express();
  app.use(defaultJsonBody());
  app.use(McpRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${TOKEN}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'convert_to_deck',
          arguments: { text: 'What filters blood? :: The nephron' },
        },
      }),
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('POST /mcp with a valid token that names no owner', () => {
  beforeEach(() => {
    vi.stubEnv('SPACES_ENDPOINT', 'https://mcp-ownerless.invalid');
    vi.stubEnv('SPACES_DEFAULT_BUCKET_NAME', 'mcp-ownerless-bucket');
    tables.clear();
    tables.set('mcp_access_tokens', {
      id: 1,
      token_hash: hashSecret(TOKEN),
      client_id: 'client-1',
      user_id: 42,
      scopes: ['mcp'],
      resource: 'https://2anki.net/mcp',
      expires_at: new Date('2099-01-01T00:00:00Z'),
      revoked_at: null,
      family_id: null,
    });
    tables.set('users', { email: 'nobody@example.com' });
    for (const method of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('refuses a convert_to_deck call with 401 invalid_token and never starts an upload', async () => {
    const handleUpload = vi.spyOn(UploadService.prototype, 'handleUpload');

    const res = await postToolCall();

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'invalid_token' });
    expect(handleUpload).not.toHaveBeenCalled();
  });
});
