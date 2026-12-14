import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import knex, { Knex } from 'knex';

import { createMcpDeckDownloadRouter } from './McpDeckDownloadRouter';
import McpDeckDownloadController from '../controllers/McpDeckDownloadController';
import {
  ResolveMcpDeckDownloadUseCase,
  DeckPresigner,
  MCP_DECK_DOWNLOAD_FAILED_MESSAGE,
} from '../usecases/mcp/ResolveMcpDeckDownloadUseCase';
import UploadRepository from '../data_layer/UploadRespository';
import ErrorHandler from './middleware/ErrorHandler';

const CONNECTOR_OBJECT_ID = '11111111-1111-1111-1111-111111111111';
const PAGE_OBJECT_ID = '22222222-2222-4222-8222-222222222222';
const UNKNOWN_OBJECT_ID = '33333333-3333-4333-8333-333333333333';
const PRESIGNED_URL = 'https://spaces.example/signed/deck.apkg?sig=abc';

let db: Knex;

async function createUploadsTable(database: Knex) {
  await database.schema.createTable('uploads', (t) => {
    t.increments('id').primary();
    t.integer('owner').notNullable();
    t.text('key');
    t.text('filename');
    t.text('object_id');
    t.float('size_mb');
    t.timestamp('created_at').defaultTo(database.fn.now());
    t.text('source');
    t.text('dedupe_key');
    t.integer('dropped_image_count');
    t.text('image_drop_reason');
    t.integer('empty_back_count');
    t.text('skipped_ai_files');
  });
}

async function saveConnectorDeck(objectId: string) {
  await new UploadRepository(db).insertConvertedDeck({
    owner: 42,
    object_id: objectId,
    key: 'owner-42-connector.apkg',
    filename: 'Pharmacology.apkg',
    size_mb: 2,
  });
}

async function saveDeckTheWayAPageConversionDoes(objectId: string) {
  await db('uploads').insert({
    object_id: objectId,
    owner: 77,
    filename: 'Page deck.apkg',
    key: 'owner-77-page.apkg',
    size_mb: 3,
  });
}

async function buildServer(
  getPresignedUrl: DeckPresigner['getPresignedUrl'] = vi.fn(
    async () => PRESIGNED_URL
  )
) {
  const uploads = new UploadRepository(db);
  const useCase = new ResolveMcpDeckDownloadUseCase(uploads, {
    getPresignedUrl,
  });
  const controller = new McpDeckDownloadController(useCase);
  const app = express();
  app.use(createMcpDeckDownloadRouter(controller));
  app.use(
    (
      err: Error,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (err) {
        void ErrorHandler(res, req, err);
      } else {
        next();
      }
    }
  );
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return { server, uploads, url: `http://127.0.0.1:${port}` };
}

async function download(baseUrl: string, objectId: string) {
  const res = await fetch(`${baseUrl}/api/mcp/decks/${objectId}/download`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(2000),
  });
  return {
    status: res.status,
    location: res.headers.get('location'),
    body: await res.text(),
  };
}

describe('GET /api/mcp/decks/:objectId/download', () => {
  beforeEach(async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
      acquireConnectionTimeout: 250,
    });
    await createUploadsTable(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('302-redirects a connector-created deck to the presigned URL', async () => {
    await saveConnectorDeck(CONNECTOR_OBJECT_ID);
    const getPresignedUrl = vi.fn(async () => PRESIGNED_URL);
    const { server, url } = await buildServer(getPresignedUrl);
    try {
      const res = await download(url, CONNECTOR_OBJECT_ID);
      expect(res.status).toBe(302);
      expect(res.location).toBe(PRESIGNED_URL);
      expect(getPresignedUrl).toHaveBeenCalledWith(
        'owner-42-connector.apkg',
        300,
        'Pharmacology.apkg'
      );
    } finally {
      server.close();
    }
  });

  it('answers a deck the connector did not create exactly like an unknown id', async () => {
    await saveDeckTheWayAPageConversionDoes(PAGE_OBJECT_ID);
    const getPresignedUrl = vi.fn(async () => PRESIGNED_URL);
    const { server, url } = await buildServer(getPresignedUrl);
    try {
      const otherDeck = await download(url, PAGE_OBJECT_ID);
      const unknown = await download(url, UNKNOWN_OBJECT_ID);
      expect(otherDeck).toEqual({ status: 404, location: null, body: '' });
      expect(otherDeck).toEqual(unknown);
      expect(getPresignedUrl).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it('returns 404 when the deck is unknown', async () => {
    const { server, url } = await buildServer();
    try {
      const res = await download(url, UNKNOWN_OBJECT_ID);
      expect(res.status).toBe(404);
    } finally {
      server.close();
    }
  });

  it('returns 404 without a lookup for a malformed object id', async () => {
    await saveConnectorDeck(CONNECTOR_OBJECT_ID);
    const { server, uploads, url } = await buildServer();
    const lookups = vi.spyOn(uploads, 'findConnectorDeckByObjectId');
    try {
      const res = await download(url, 'not-a-real-id');
      expect(res.status).toBe(404);
      expect(lookups).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it('still redirects a connector deck saved under the old marker', async () => {
    await db('uploads').insert({
      owner: 42,
      object_id: CONNECTOR_OBJECT_ID,
      key: '42-old-connector.apkg',
      filename: 'Pharmacology.apkg',
      source: 'app',
    });
    const { server, url } = await buildServer();
    try {
      const res = await download(url, CONNECTOR_OBJECT_ID);
      expect(res.status).toBe(302);
    } finally {
      server.close();
    }
  });

  it('returns 404 when the connector row has no storage key', async () => {
    await db('uploads').insert({
      owner: 42,
      object_id: CONNECTOR_OBJECT_ID,
      key: null,
      filename: 'Pharmacology.apkg',
      source: 'app',
    });
    const getPresignedUrl = vi.fn(async () => PRESIGNED_URL);
    const { server, url } = await buildServer(getPresignedUrl);
    try {
      const res = await download(url, CONNECTOR_OBJECT_ID);
      expect(res.status).toBe(404);
      expect(getPresignedUrl).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  describe('when resolving the deck fails', () => {
    const GENERIC_ERROR = {
      code: 'unknown',
      message: MCP_DECK_DOWNLOAD_FAILED_MESSAGE,
    };
    const INTERNALS =
      /select|uploads|object_id|ECONNREFUSED|169\.254|\n\s+at /i;
    const unhandled = vi.fn();

    beforeEach(() => {
      unhandled.mockClear();
      process.on('unhandledRejection', unhandled);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      vi.spyOn(console, 'info').mockImplementation(() => undefined);
    });

    afterEach(() => {
      process.off('unhandledRejection', unhandled);
      vi.restoreAllMocks();
    });

    it('answers the generic 500 when the database lookup rejects', async () => {
      await saveConnectorDeck(CONNECTOR_OBJECT_ID);
      const getPresignedUrl = vi.fn(async () => PRESIGNED_URL);
      const { server, url } = await buildServer(getPresignedUrl);
      const connectionHeldElsewhere = await db.transaction();
      try {
        const res = await download(url, CONNECTOR_OBJECT_ID);
        expect(res.status).toBe(500);
        expect(JSON.parse(res.body)).toEqual(GENERIC_ERROR);
        expect(res.body).not.toMatch(INTERNALS);
        expect(getPresignedUrl).not.toHaveBeenCalled();
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        await connectionHeldElsewhere.rollback();
        server.close();
      }
    });

    it('answers the generic 500 when the driver drops the connection mid-query', async () => {
      await saveConnectorDeck(CONNECTOR_OBJECT_ID);
      const driver = db.client as unknown as {
        _query: (...args: unknown[]) => Promise<unknown>;
      };
      vi.spyOn(driver, '_query').mockRejectedValue(
        new Error('Connection terminated unexpectedly')
      );
      const { server, url } = await buildServer();
      try {
        const res = await download(url, CONNECTOR_OBJECT_ID);
        expect(res.status).toBe(500);
        expect(JSON.parse(res.body)).toEqual(GENERIC_ERROR);
        expect(res.body).not.toMatch(INTERNALS);
        expect(res.body).not.toContain('Connection terminated');
        expect(res.body).not.toContain(CONNECTOR_OBJECT_ID);
        expect(unhandled).not.toHaveBeenCalled();
        const serverLog = inspect(vi.mocked(console.error).mock.calls);
        expect(serverLog).toContain('Connection terminated unexpectedly');
        expect(serverLog).not.toContain(CONNECTOR_OBJECT_ID);
      } finally {
        server.close();
      }
    });

    it('answers the generic 500 when presigning the stored deck rejects', async () => {
      await saveConnectorDeck(CONNECTOR_OBJECT_ID);
      const storageUnreachable = Object.assign(
        new Error('connect ECONNREFUSED 169.254.169.254:80'),
        { code: 'ECONNREFUSED', errno: -111 }
      );
      const { server, url } = await buildServer(async () => {
        throw storageUnreachable;
      });
      try {
        const res = await download(url, CONNECTOR_OBJECT_ID);
        expect(res.status).toBe(500);
        expect(JSON.parse(res.body)).toEqual(GENERIC_ERROR);
        expect(res.body).not.toMatch(INTERNALS);
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        server.close();
      }
    });
  });
});
