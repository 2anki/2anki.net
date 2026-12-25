import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import knex, { Knex } from 'knex';

const signedIn = vi.hoisted(() => ({ owner: 0 }));
const s3 = vi.hoisted(() => ({ putKeys: [] as string[] }));
const database = vi.hoisted(() => ({ current: null as Knex | null }));

vi.mock('@aws-sdk/client-s3', async (importActual) => {
  const actual = await importActual<typeof import('@aws-sdk/client-s3')>();
  class RecordingS3Client {
    async send(command: unknown) {
      if (command instanceof actual.PutObjectCommand) {
        s3.putKeys.push(String(command.input.Key));
      }
      return {};
    }
  }
  return { ...actual, S3Client: RecordingS3Client };
});

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: vi.fn(
    async (_client: unknown, command: { input: { Key: string } }) =>
      `https://bucket.example.test/${command.input.Key}?signed=1`
  ),
}));

vi.mock('../data_layer', () => ({
  getDatabase: () => database.current,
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

import ImageOcclusionRouter from './ImageOcclusionRouter';
import ErrorHandler from './middleware/ErrorHandler';

const OWNER = 7;
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const WEBP = Buffer.from('RIFF\u0024\u0000\u0000\u0000WEBPVP8 ', 'latin1');
const GIF = Buffer.from('GIF89a\u0001\u0000\u0001\u0000', 'latin1');
const HTML = Buffer.from('<html><script>alert(1)</script></html>');
const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
);

function draftKeyEndingIn(ext: string): RegExp {
  return new RegExp(`^io-drafts/${OWNER}/[0-9a-f-]{36}\\.${ext}$`);
}

describe('POST /api/image-occlusion/draft/image names the stored object from its bytes', () => {
  let server: http.Server;
  let baseUrl: string;

  function upload(bytes: Buffer, filename: string, mimetype: string) {
    const form = new FormData();
    form.append(
      'image',
      new Blob([new Uint8Array(bytes)], { type: mimetype }),
      filename
    );
    return fetch(`${baseUrl}/api/image-occlusion/draft/image`, {
      method: 'POST',
      body: form,
    });
  }

  beforeAll(async () => {
    vi.stubEnv('SPACES_DEFAULT_BUCKET_NAME', 'test-bucket');
    vi.stubEnv('SPACES_ENDPOINT', 'https://spaces.example.test');
    database.current = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    const app = express();
    app.use(ImageOcclusionRouter());
    app.use(
      (
        err: Error,
        req: express.Request,
        res: express.Response,
        next: express.NextFunction
      ) => {
        if (!err) {
          next();
          return;
        }
        void ErrorHandler(res, req, err);
      }
    );
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await database.current?.destroy();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    signedIn.owner = OWNER;
    s3.putKeys = [];
  });

  it.each([
    ['a PNG', PNG, 'plate.png', 'image/png', 'png'],
    ['a JPEG', JPEG, 'scan.jpg', 'image/jpeg', 'jpg'],
    ['a WebP', WEBP, 'diagram.webp', 'image/webp', 'webp'],
    ['a GIF', GIF, 'loop.gif', 'image/gif', 'gif'],
  ])(
    'stores %s under the owner’s draft folder and signs that key',
    async (_label, bytes, filename, mimetype, ext) => {
      const res = await upload(bytes, filename, mimetype);
      const body = (await res.json()) as {
        s3Key: string;
        presignedUrl: string;
      };

      expect(res.status).toBe(200);
      expect(s3.putKeys).toHaveLength(1);
      expect(s3.putKeys[0]).toMatch(draftKeyEndingIn(ext));
      expect(body).toEqual({
        s3Key: s3.putKeys[0],
        presignedUrl: `https://bucket.example.test/${s3.putKeys[0]}?signed=1`,
      });
    }
  );

  it.each([
    ['an .html name', 'page.html'],
    ['an .svg name', 'vector.svg'],
    ['a parent-directory name', '../x'],
    ['a name with no extension', 'plate'],
    ['an upper-case extension', 'PLATE.PNG'],
  ])('ignores %s and keys a real PNG as .png', async (_label, filename) => {
    const res = await upload(PNG, filename, 'image/png');

    expect(res.status).toBe(200);
    expect(s3.putKeys).toHaveLength(1);
    expect(s3.putKeys[0]).toMatch(draftKeyEndingIn('png'));
  });

  it('keys a JPEG named .jpeg as .jpg', async () => {
    await upload(JPEG, 'scan.jpeg', 'image/jpeg');

    expect(s3.putKeys[0]).toMatch(draftKeyEndingIn('jpg'));
  });

  it.each([
    ['HTML', HTML, 'page.png'],
    ['SVG', SVG, 'vector.png'],
    ['HTML under an .html name', HTML, 'page.html'],
  ])(
    'refuses %s declared as image/png without storing it',
    async (_label, bytes, filename) => {
      const res = await upload(bytes, filename, 'image/png');
      const body = (await res.json()) as { code: string };

      expect(res.status).toBe(415);
      expect(body.code).toBe('unsupported_format');
      expect(s3.putKeys).toEqual([]);
    }
  );

  it('still refuses a file whose declared type is not an image', async () => {
    const res = await upload(HTML, 'page.html', 'text/html');

    expect(res.status).toBe(400);
    expect(s3.putKeys).toEqual([]);
  });
});
