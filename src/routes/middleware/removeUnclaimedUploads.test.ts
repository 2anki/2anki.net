import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import multer from 'multer';

import { removeUnclaimedUploads } from './removeUnclaimedUploads';
import { markUploadsHandedOff } from '../../lib/upload/uploadHandOff';

type Answer = (
  req: express.Request,
  res: express.Response,
  uploaded: string[]
) => void | Promise<void>;

function uploadedPaths(req: express.Request): string[] {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  return [...(req.file ? [req.file] : []), ...files].map((f) => f.path);
}

async function startApp(
  uploadDir: string,
  answer: Answer,
  shape: 'array' | 'single' | 'fields' = 'array'
) {
  const upload = multer({ dest: uploadDir });
  const parse = {
    array: upload.array('file', 5),
    single: upload.single('file'),
    fields: upload.fields([{ name: 'file', maxCount: 5 }]),
  }[shape];
  const seen: string[] = [];
  const app = express();
  app.post(
    '/upload',
    removeUnclaimedUploads(uploadDir),
    parse,
    async (req, res) => {
      const files =
        req.files != null && !Array.isArray(req.files)
          ? Object.values(req.files).flat()
          : undefined;
      const uploaded = files ? files.map((f) => f.path) : uploadedPaths(req);
      seen.push(...uploaded);
      await answer(req, res, uploaded);
    }
  );
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}/upload`, seen };
}

function form(fileCount = 1): FormData {
  const body = new FormData();
  for (let i = 0; i < fileCount; i += 1) {
    body.append('file', new Blob([`card ${i}`]), `notes-${i}.md`);
  }
  body.append('data', '{not json');
  return body;
}

const exists = (p: string) => fs.existsSync(p);

describe('removeUnclaimedUploads', () => {
  let uploadDir: string;
  let outsideDir: string;
  let server: http.Server | undefined;

  beforeEach(() => {
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'refusal-uploads-'));
    outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'refusal-outside-'));
  });

  afterEach(async () => {
    if (server) {
      await new Promise((resolve) => server?.close(resolve));
      server = undefined;
    }
    fs.rmSync(uploadDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  });

  it.each([
    [400, 'array'],
    [413, 'array'],
    [409, 'single'],
    [400, 'fields'],
    [200, 'array'],
    [500, 'array'],
    [503, 'single'],
  ] as const)(
    'removes the temp files when the route answers %i without a hand-off (%s upload)',
    async (status, shape) => {
      const app = await startApp(
        uploadDir,
        (_req, res) => {
          res.status(status).json({ message: 'Invalid JSON in data field.' });
        },
        shape
      );
      server = app.server;

      const response = await fetch(app.url, {
        method: 'POST',
        body: form(shape === 'single' ? 1 : 2),
      });

      expect(response.status).toBe(status);
      expect(app.seen.length).toBeGreaterThan(0);
      await vi.waitFor(() => {
        expect(app.seen.filter(exists)).toEqual([]);
      });
      expect(fs.readdirSync(uploadDir)).toEqual([]);
    }
  );

  it('removes the temp files when the route answers with a limit redirect', async () => {
    const app = await startApp(uploadDir, (_req, res) => {
      res.redirect('/limit?kind=anonymous&cards=40');
    });
    server = app.server;

    const response = await fetch(app.url, {
      method: 'POST',
      body: form(2),
      redirect: 'manual',
    });

    expect(response.status).toBe(302);
    await vi.waitFor(() => {
      expect(app.seen.filter(exists)).toEqual([]);
    });
    expect(app.seen).toHaveLength(2);
  });

  it('keeps the files a background job took over after the 202', async () => {
    let jobRead: Promise<string[]> | undefined;
    let finishJob: () => void = () => {};
    const jobMayRead = new Promise<void>((resolve) => {
      finishJob = resolve;
    });
    const app = await startApp(uploadDir, (_req, res, uploaded) => {
      markUploadsHandedOff(res);
      jobRead = jobMayRead.then(() =>
        Promise.all(uploaded.map((p) => fs.promises.readFile(p, 'utf8')))
      );
      res.status(202).json({ jobId: 'job-1' });
    });
    server = app.server;

    const response = await fetch(app.url, { method: 'POST', body: form(2) });
    expect(response.status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 50));
    finishJob();

    expect(await jobRead).toEqual(['card 0', 'card 1']);
    expect(app.seen.filter(exists)).toEqual(app.seen);
    expect(app.seen).toHaveLength(2);
  });

  it('keeps the files a handed-off job owns whatever status the route answers', async () => {
    const app = await startApp(uploadDir, (_req, res) => {
      markUploadsHandedOff(res);
      res.status(500).json({ message: 'answered after the job started' });
    });
    server = app.server;

    const response = await fetch(app.url, { method: 'POST', body: form(1) });

    expect(response.status).toBe(500);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(app.seen.filter(exists)).toEqual(app.seen);
    expect(app.seen).toHaveLength(1);
  });

  it('lets a successful conversion clean up its own files as before', async () => {
    const app = await startApp(uploadDir, async (_req, res, uploaded) => {
      await Promise.all(uploaded.map((p) => fs.promises.unlink(p)));
      res.status(200).json({ ok: true });
    });
    server = app.server;

    const response = await fetch(app.url, { method: 'POST', body: form(1) });

    expect(response.status).toBe(200);
    expect(fs.readdirSync(uploadDir)).toEqual([]);
  });

  it('ignores a refused request whose files the route already removed', async () => {
    const app = await startApp(uploadDir, async (_req, res, uploaded) => {
      await Promise.all(uploaded.map((p) => fs.promises.unlink(p)));
      res.status(400).json({ message: 'refused' });
    });
    server = app.server;

    const response = await fetch(app.url, { method: 'POST', body: form(1) });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: 'refused' });
    expect(fs.readdirSync(uploadDir)).toEqual([]);
  });

  it.each([
    ['an absolute path in another directory', (outside: string) => outside],
    [
      'a path that climbs out of the upload directory',
      (outside: string, dir: string) =>
        path.join(dir, '..', path.basename(path.dirname(outside)), 'kept.txt'),
    ],
    [
      'a sibling directory sharing the upload directory prefix',
      (_outside: string, dir: string) => `${dir}-sibling/kept.txt`,
    ],
  ])('never touches %s', async (_label, pathFor) => {
    const outsideFile = path.join(outsideDir, 'kept.txt');
    fs.writeFileSync(outsideFile, 'keep me');
    const siblingDir = `${uploadDir}-sibling`;
    fs.mkdirSync(siblingDir);
    fs.writeFileSync(path.join(siblingDir, 'kept.txt'), 'keep me too');
    const target = pathFor(outsideFile, uploadDir);

    const app = await startApp(uploadDir, (req, res) => {
      const files = req.files as Express.Multer.File[];
      files[0].path = target;
      res.status(400).json({ message: 'refused' });
    });
    server = app.server;

    try {
      const response = await fetch(app.url, { method: 'POST', body: form(1) });

      expect(response.status).toBe(400);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(fs.readFileSync(outsideFile, 'utf8')).toBe('keep me');
      expect(fs.readFileSync(path.join(siblingDir, 'kept.txt'), 'utf8')).toBe(
        'keep me too'
      );
    } finally {
      fs.rmSync(siblingDir, { recursive: true, force: true });
    }
  });

  it('does nothing for a route that keeps uploads in memory', async () => {
    const app = express();
    let answered = false;
    app.post(
      '/upload',
      removeUnclaimedUploads(undefined),
      multer({ storage: multer.memoryStorage() }).single('file'),
      (_req, res) => {
        answered = true;
        res.status(400).json({ message: 'refused' });
      }
    );
    server = http.createServer(app);
    await new Promise<void>((resolve) => server?.listen(0, resolve));
    const { port } = server.address() as AddressInfo;

    const response = await fetch(`http://127.0.0.1:${port}/upload`, {
      method: 'POST',
      body: form(1),
    });

    expect(response.status).toBe(400);
    expect(answered).toBe(true);
  });
});
