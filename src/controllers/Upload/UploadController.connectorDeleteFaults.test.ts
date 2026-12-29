import { vi, type Mock } from 'vitest';
import express from 'express';
import knex, { type Knex } from 'knex';

import UploadController from './UploadController';
import ErrorHandler from '../../routes/middleware/ErrorHandler';
import { DropboxRepository } from '../../data_layer/DropboxRepository';
import { GoogleDriveRepository } from '../../data_layer/GoogleDriveRepository';
import { DeleteDropboxUploadUseCase } from '../../usecases/uploads/DeleteDropboxUploadUseCase';
import { DeleteGoogleDriveUploadUseCase } from '../../usecases/uploads/DeleteGoogleDriveUploadUseCase';
import type UploadService from '../../services/UploadService';
import type NotionService from '../../services/NotionService';

const OWNER = 42;
const OTHER_OWNER = 7;

interface FakeResponse {
  headersSent: boolean;
  statusCode: number;
  body: unknown;
  locals: Record<string, unknown>;
  status: Mock;
  json: Mock;
}

const makeResponse = (): FakeResponse => {
  const state: FakeResponse = {
    headersSent: false,
    statusCode: 200,
    body: undefined,
    locals: { owner: OWNER },
    status: vi.fn(),
    json: vi.fn(),
  };
  state.status = vi.fn((code: number) => {
    state.statusCode = code;
    return state;
  });
  state.json = vi.fn((body: unknown) => {
    state.body = body;
    state.headersSent = true;
    return state;
  });
  return state;
};

async function createConnectorDatabase(): Promise<Knex> {
  const database = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await database.schema.createTable('dropbox_uploads', (t) => {
    t.integer('id').primary();
    t.integer('owner').notNullable();
    t.string('name').notNullable();
  });
  await database.schema.createTable('google_drive_uploads', (t) => {
    t.string('id').primary();
    t.integer('owner').notNullable();
    t.string('name').notNullable();
  });
  await database('dropbox_uploads').insert({
    id: 3,
    owner: OTHER_OWNER,
    name: 'Synthetic Dropbox file',
  });
  await database('google_drive_uploads').insert({
    id: 'drive-file-1',
    owner: OTHER_OWNER,
    name: 'Synthetic Drive file',
  });
  return database;
}

function makeController(
  dropboxRepository: DropboxRepository,
  googleDriveRepository: GoogleDriveRepository
) {
  return new UploadController(
    {} as UploadService,
    {} as NotionService,
    undefined,
    new DeleteDropboxUploadUseCase(dropboxRepository),
    undefined,
    new DeleteGoogleDriveUploadUseCase(googleDriveRepository)
  );
}

const postgresShutdown = () =>
  Object.assign(
    new Error('terminating connection due to administrator command'),
    { code: '57P01' }
  );

const knexPoolTimeout = () =>
  Object.assign(
    new Error(
      'Knex: Timeout acquiring a connection. The pool is probably full.'
    ),
    { name: 'KnexTimeoutError' }
  );

const sources = [
  {
    source: 'Dropbox',
    table: 'dropbox_uploads',
    id: '3',
    remove: (
      controller: UploadController,
      req: express.Request,
      res: express.Response
    ) => controller.deleteDropboxUpload(req, res),
  },
  {
    source: 'Google Drive',
    table: 'google_drive_uploads',
    id: 'drive-file-1',
    remove: (
      controller: UploadController,
      req: express.Request,
      res: express.Response
    ) => controller.deleteGoogleDriveUpload(req, res),
  },
];

describe.each(sources)(
  'UploadController $source delete',
  ({ table, id, remove }) => {
    let database: Knex;
    let dropboxRepository: DropboxRepository;
    let googleDriveRepository: GoogleDriveRepository;
    let controller: UploadController;

    beforeEach(async () => {
      database = await createConnectorDatabase();
      dropboxRepository = new DropboxRepository(database);
      googleDriveRepository = new GoogleDriveRepository(database);
      controller = makeController(dropboxRepository, googleDriveRepository);
    });

    afterEach(async () => {
      await database.destroy();
    });

    const requestFor = (uploadId: string) =>
      ({
        params: { id: uploadId },
        path: `/api/upload/${table}/mine/${uploadId}`,
        method: 'DELETE',
        query: {},
        files: [],
      }) as unknown as express.Request;

    it("answers 404 and deletes nothing for another user's upload id", async () => {
      const res = makeResponse();

      await remove(
        controller,
        requestFor(id),
        res as unknown as express.Response
      );

      expect(res.statusCode).toBe(404);
      expect(await database(table).where({ id }).first()).toMatchObject({
        owner: OTHER_OWNER,
      });
    });

    it('deletes the row for its owner', async () => {
      await database(table).where({ id }).update({ owner: OWNER });
      const res = makeResponse();

      await remove(
        controller,
        requestFor(id),
        res as unknown as express.Response
      );

      expect(res.statusCode).toBe(200);
      expect(await database(table).where({ id }).first()).toBeUndefined();
    });

    it.each([
      ['a dropped Postgres connection', postgresShutdown],
      ['a Knex pool timeout', knexPoolTimeout],
    ])(
      'answers 500, not 404, after %s',
      async (_label: string, fault: () => Error) => {
        const errorSpy = vi
          .spyOn(console, 'error')
          .mockImplementation(() => {});
        vi.spyOn(dropboxRepository, 'deleteByIdAndOwner').mockRejectedValue(
          fault()
        );
        vi.spyOn(googleDriveRepository, 'deleteByIdAndOwner').mockRejectedValue(
          fault()
        );
        const req = requestFor(id);
        const res = makeResponse();

        const failure = await remove(
          controller,
          req,
          res as unknown as express.Response
        ).then(
          () => null,
          (err: Error) => err
        );
        expect(failure).toBeInstanceOf(Error);
        await ErrorHandler(
          res as unknown as express.Response,
          req,
          failure as Error
        );

        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
          code: 'unknown',
          message:
            'Something broke on our end. Try again, and if it keeps failing, email support@2anki.net.',
        });
        errorSpy.mockRestore();
      }
    );
  }
);
