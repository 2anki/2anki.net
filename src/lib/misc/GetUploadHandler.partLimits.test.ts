import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';

import { getUploadHandler } from './GetUploadHandler';
import { getMaxUploadCount } from './getMaxUploadCount';
import { MAX_FORM_FIELDS } from './multipartCountLimits';

let uploadBase: string;
let server: http.Server;
let baseUrl: string;

function formWithFields(fieldCount: number, fileCount = 1): FormData {
  const form = new FormData();
  for (let index = 0; index < fileCount; index += 1) {
    form.append('pakker', new Blob(['<p>notes</p>']), `notes-${index}.html`);
  }
  for (let index = 0; index < fieldCount; index += 1) {
    form.append(`setting-${index}`, 'on');
  }
  return form;
}

async function send(form: FormData, paying: boolean) {
  const res = await fetch(`${baseUrl}/upload`, {
    method: 'POST',
    headers: { 'x-paying': paying ? 'yes' : 'no' },
    body: form,
  });
  return res.json() as Promise<{
    error: string | null;
    files: number;
    fields: number;
  }>;
}

beforeAll(async () => {
  uploadBase = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-part-limits-'));
  vi.stubEnv('UPLOAD_BASE', uploadBase);
  const app = express();
  app.post('/upload', (req, res) => {
    res.locals.subscriber = req.headers['x-paying'] === 'yes';
    getUploadHandler(res)(req, res, (error) => {
      const files = Array.isArray(req.files) ? req.files.length : 0;
      res.json({
        error: (error as { code?: string } | undefined)?.code ?? null,
        files,
        fields: Object.keys(req.body ?? {}).length,
      });
    });
  });
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  vi.unstubAllEnvs();
  fs.rmSync(uploadBase, { recursive: true, force: true });
});

describe('getUploadHandler part limits', () => {
  it.each([false, true])(
    'takes a file with %s paying and every allowed form field',
    async (paying) => {
      expect(await send(formWithFields(MAX_FORM_FIELDS), paying)).toEqual({
        error: null,
        files: 1,
        fields: MAX_FORM_FIELDS,
      });
    }
  );

  it.each([false, true])(
    'refuses one form field past the cap with %s paying',
    async (paying) => {
      expect(await send(formWithFields(MAX_FORM_FIELDS + 1), paying)).toEqual(
        expect.objectContaining({ error: 'LIMIT_FIELD_COUNT' })
      );
    }
  );

  it('still takes a paying batch larger than the free file cap', async () => {
    const batch = getMaxUploadCount(false) + 1;
    expect(await send(formWithFields(0, batch), true)).toEqual({
      error: null,
      files: batch,
      fields: 0,
    });
  });

  it('still refuses a free batch past the free file cap', async () => {
    const result = await send(
      formWithFields(0, getMaxUploadCount(false) + 1),
      false
    );
    expect(result.error).toBe('LIMIT_FILE_COUNT');
  });
});
