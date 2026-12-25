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

type Visitor = 'signed-out' | 'free' | 'paying';

async function send(form: FormData, visitor: Visitor) {
  const res = await fetch(`${baseUrl}/upload`, {
    method: 'POST',
    headers: { 'x-visitor': visitor },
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
    const visitor = req.headers['x-visitor'];
    if (visitor !== 'signed-out') {
      res.locals.owner = 42;
      res.locals.subscriber = visitor === 'paying';
    }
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
  it.each(['free', 'paying'] as const)(
    'takes a file from a %s account and every allowed form field',
    async (visitor) => {
      expect(await send(formWithFields(MAX_FORM_FIELDS), visitor)).toEqual({
        error: null,
        files: 1,
        fields: MAX_FORM_FIELDS,
      });
    }
  );

  it.each(['free', 'paying'] as const)(
    'refuses one form field past the cap from a %s account',
    async (visitor) => {
      expect(await send(formWithFields(MAX_FORM_FIELDS + 1), visitor)).toEqual(
        expect.objectContaining({ error: 'LIMIT_FIELD_COUNT' })
      );
    }
  );

  it('still takes a paying batch larger than the free file cap', async () => {
    const batch = getMaxUploadCount(false) + 1;
    expect(await send(formWithFields(0, batch), 'paying')).toEqual({
      error: null,
      files: batch,
      fields: 0,
    });
  });

  it('still refuses a free batch past the free file cap', async () => {
    const result = await send(
      formWithFields(0, getMaxUploadCount(false) + 1),
      'free'
    );
    expect(result.error).toBe('LIMIT_FILE_COUNT');
  });

  describe('signed out, with nothing on res.locals', () => {
    it('takes a file and every allowed form field', async () => {
      expect(await send(formWithFields(MAX_FORM_FIELDS), 'signed-out')).toEqual(
        { error: null, files: 1, fields: MAX_FORM_FIELDS }
      );
    });

    it('refuses one form field past the cap', async () => {
      expect(
        await send(formWithFields(MAX_FORM_FIELDS + 1), 'signed-out')
      ).toEqual(expect.objectContaining({ error: 'LIMIT_FIELD_COUNT' }));
    });

    it('takes the free file cap', async () => {
      const batch = getMaxUploadCount(false);
      expect(await send(formWithFields(0, batch), 'signed-out')).toEqual({
        error: null,
        files: batch,
        fields: 0,
      });
    });

    it('refuses one file past the free file cap', async () => {
      const result = await send(
        formWithFields(0, getMaxUploadCount(false) + 1),
        'signed-out'
      );
      expect(result.error).toBe('LIMIT_FILE_COUNT');
    });
  });
});
