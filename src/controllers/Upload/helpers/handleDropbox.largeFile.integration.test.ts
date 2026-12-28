import crypto from 'node:crypto';
import { vi } from 'vitest';
import type express from 'express';

vi.mock('../../../services/observability/instrumentedAxios');

import instrumentedAxios from '../../../services/observability/instrumentedAxios';
import { getDatabase } from '../../../data_layer';
import { DropboxRepository } from '../../../data_layer/DropboxRepository';
import { GetDropboxUploadsUseCase } from '../../../usecases/uploads/GetDropboxUploadsUseCase';
import { handleDropbox } from './handleDropbox';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const LARGEST_INTEGER_COLUMN_VALUE = 2 ** 31 - 1;

(RUN_INTEGRATION ? describe : describe.skip)(
  'handleDropbox against the migrated dropbox_uploads table (integration)',
  () => {
    const db = getDatabase();
    const threeGibibytes = 3 * 1024 ** 3;
    let owner: number;

    afterAll(() => db.destroy());

    async function pick(bytes: number, locals: Record<string, unknown>) {
      vi.mocked(instrumentedAxios.get).mockResolvedValue({
        data: Buffer.from('PK\x03\x04 lecture recording'),
      } as never);
      const req = {
        body: {
          files: JSON.stringify([
            {
              bytes,
              icon: '',
              id: 'id:lecture-recording',
              isDir: false,
              link: 'https://dl.dropboxusercontent.com/s/lecture.zip',
              linkType: 'direct',
              name: 'lecture.zip',
            },
          ]),
        },
      } as unknown as express.Request;
      const status = vi.fn().mockReturnThis();
      const json = vi.fn();
      const res = {
        locals: { owner, ...locals },
        status,
        json,
      } as unknown as express.Response;
      const handleUpload = vi.fn();

      await handleDropbox(req, res, handleUpload);
      return { status, handleUpload };
    }

    beforeEach(() => {
      vi.clearAllMocks();
      owner = crypto.randomInt(1_500_000_000, LARGEST_INTEGER_COLUMN_VALUE);
    });

    afterEach(async () => {
      await db('dropbox_uploads').where({ owner }).del();
    });

    it('takes a paying pick declared over 2 GiB on to the download and records its size', async () => {
      const { status, handleUpload } = await pick(threeGibibytes, {
        subscriber: true,
      });

      expect(status).not.toHaveBeenCalled();
      expect(handleUpload).toHaveBeenCalledTimes(1);
      const rows = await new GetDropboxUploadsUseCase(
        new DropboxRepository(db)
      ).execute(owner, 10, 0);
      expect(rows).toMatchObject([
        { name: 'lecture.zip', bytes: threeGibibytes },
      ]);
    });

    it('records a pick at the old integer ceiling as before', async () => {
      const { handleUpload } = await pick(LARGEST_INTEGER_COLUMN_VALUE, {
        subscriber: true,
      });

      expect(handleUpload).toHaveBeenCalledTimes(1);
      const rows = await new GetDropboxUploadsUseCase(
        new DropboxRepository(db)
      ).execute(owner, 10, 0);
      expect(rows).toMatchObject([{ bytes: LARGEST_INTEGER_COLUMN_VALUE }]);
    });
  }
);
