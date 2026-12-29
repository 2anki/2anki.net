import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import knex, { Knex } from 'knex';

import ErrorHandler from './middleware/ErrorHandler';

const database = vi.hoisted(() => ({ current: null as Knex | null }));
const signedIn = vi.hoisted(() => ({ owner: 0 }));

vi.mock('../data_layer', () => ({
  __esModule: true,
  getDatabase: () => database.current,
}));

vi.mock('../lib/storage/StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return { delete: vi.fn() };
  }),
}));

vi.mock('./middleware/RequireAuthentication', () => {
  const middleware = (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    res.locals.owner = signedIn.owner;
    next();
  };
  return {
    __esModule: true,
    default: middleware,
    OptionalAuthentication: middleware,
  };
});

import UploadRouter from './UploadRouter';

const OWNER = 42;
const OTHER_OWNER = 7;

const GENERIC_FAILURE = {
  code: 'unknown',
  message:
    'Something broke on our end. Try again, and if it keeps failing, email support@2anki.net.',
};

const sources = [
  { source: 'Dropbox', table: 'dropbox_uploads', path: 'dropbox', id: '3' },
  {
    source: 'Google Drive',
    table: 'google_drive_uploads',
    path: 'google_drive',
    id: 'drive-file-1',
  },
];

describe.each(sources)(
  'DELETE /api/upload/$path/mine/:id through the app error funnel',
  ({ table, path, id }) => {
    let db: Knex;
    let server: http.Server;
    let baseUrl: string;

    function remove() {
      return fetch(`${baseUrl}/api/upload/${path}/mine/${id}`, {
        method: 'DELETE',
      });
    }

    beforeEach(async () => {
      db = knex({
        client: 'better-sqlite3',
        connection: { filename: ':memory:' },
        useNullAsDefault: true,
      });
      await db.schema.createTable('dropbox_uploads', (t) => {
        t.integer('id').primary();
        t.integer('owner').notNullable();
        t.string('name').notNullable();
      });
      await db.schema.createTable('google_drive_uploads', (t) => {
        t.string('id').primary();
        t.integer('owner').notNullable();
        t.string('name').notNullable();
      });
      await db('dropbox_uploads').insert({
        id: 3,
        owner: OTHER_OWNER,
        name: 'Synthetic Dropbox file',
      });
      await db('google_drive_uploads').insert({
        id: 'drive-file-1',
        owner: OTHER_OWNER,
        name: 'Synthetic Drive file',
      });
      database.current = db;
      signedIn.owner = OWNER;

      const app = express();
      app.use(UploadRouter());
      app.use(
        (
          err: Error,
          req: express.Request,
          res: express.Response,
          next: () => void
        ) => {
          if (err) {
            ErrorHandler(res, req, err);
          } else {
            next();
          }
        }
      );
      server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, resolve));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterEach(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.destroy();
      vi.restoreAllMocks();
    });

    it("answers 404 and keeps another user's row", async () => {
      const res = await remove();

      expect(res.status).toBe(404);
      expect(await db(table).where({ id }).first()).toMatchObject({
        owner: OTHER_OWNER,
      });
    });

    it("deletes the caller's own row", async () => {
      await db(table).where({ id }).update({ owner: OWNER });

      const res = await remove();

      expect(res.status).toBe(200);
      expect(await db(table).where({ id }).first()).toBeUndefined();
    });

    it('answers 500 with the generic message when the database pool is gone', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await db.destroy();

      const res = await remove();

      expect(res.status).toBe(500);
      expect(await res.json()).toEqual(GENERIC_FAILURE);
    });
  }
);
