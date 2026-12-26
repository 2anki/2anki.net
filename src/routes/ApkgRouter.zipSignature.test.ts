import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import knex, { type Knex } from 'knex';

const locals = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const database = vi.hoisted(() => ({ current: null as Knex | null }));
const renderDocument = vi.hoisted(() => vi.fn());
const renderPreviewImage = vi.hoisted(() => vi.fn());
const track = vi.hoisted(() => vi.fn());

vi.mock('../data_layer', () => ({
  __esModule: true,
  getDatabase: () => database.current,
}));

vi.mock('../data_layer/UsersRepository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      getPrintUsage: vi.fn().mockResolvedValue({ prints_used: 0 }),
      incrementPrintUsage: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

vi.mock('../services/events/track', () => ({ track }));

vi.mock('../services/PdfRenderService', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../services/PdfRenderService')>();
  return {
    ...actual,
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { renderDocument, renderPreviewImage };
    }),
  };
});

vi.mock('./middleware/RequireAllowedOrigin', () => ({
  __esModule: true,
  default: (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    Object.assign(res.locals, locals.current);
    next();
  },
}));

vi.mock('./middleware/RequireAuthentication', () => ({
  __esModule: true,
  default: (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    Object.assign(res.locals, locals.current);
    next();
  },
}));

import ApkgRouter from './ApkgRouter';
import { UNREADABLE_APKG_MESSAGE } from '../services/ApkgPreviewService/extractApkg';
import { buildTinyApkg } from '../test/fixtures/apkg/buildTinyApkg';

const FREE = { owner: 7 };
const PAYING = { owner: 7, subscriber: true };
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// The zip's own offsets are moved past the prefix, so a reader that looks
// only at the end of the file opens it as the deck.
function behindPrefix(prefix: Buffer, zip: Buffer): Buffer {
  const out = Buffer.concat([prefix, zip]);
  const end = out.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const directory = out.readUInt32LE(end + 16) + prefix.length;
  out.writeUInt32LE(directory, end + 16);
  let at = directory;
  while (out.readUInt32LE(at) === 0x02014b50) {
    out.writeUInt32LE(out.readUInt32LE(at + 42) + prefix.length, at + 42);
    at +=
      46 +
      out.readUInt16LE(at + 28) +
      out.readUInt16LE(at + 30) +
      out.readUInt16LE(at + 32);
  }
  return out;
}

const NOT_A_ZIP: [string, Buffer][] = [
  ['HTML', Buffer.from('<!doctype html><html><body>deck</body></html>')],
  ['a PNG', Buffer.concat([PNG_HEAD, Buffer.from('image data')])],
  ['a PNG with a deck appended', behindPrefix(PNG_HEAD, buildTinyApkg())],
];

const DECK_TOOLS = ['/api/apkg/csv', '/api/apkg/pdf', '/api/apkg/pdf/preview'];

describe('apkg uploads are checked for a zip signature before any work', () => {
  let server: http.Server;
  let baseUrl: string;
  let db: Knex;

  beforeAll(async () => {
    process.env.UPLOAD_BASE = os.tmpdir();
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    database.current = db;
    await db.schema.createTable('notion_tokens', (t) => {
      t.integer('owner');
      t.text('token');
      t.text('bot_id');
      t.timestamp('invalidated_at');
    });
    await db.schema.createTable('jobs', (t) => {
      t.increments('id');
      t.text('object_id');
      t.text('owner');
      t.text('type');
    });
    const app = express();
    app.use(ApkgRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await db.destroy();
  });

  beforeEach(() => {
    locals.current = PAYING;
    track.mockReset();
    renderDocument.mockReset().mockResolvedValue(Buffer.from('%PDF-1.7'));
    renderPreviewImage.mockReset().mockResolvedValue(Buffer.from('png'));
  });

  function post(route: string, bytes: Buffer, filename: string) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)]), filename);
    return fetch(`${baseUrl}${route}`, { method: 'POST', body: form });
  }

  describe.each(DECK_TOOLS)('%s', (route) => {
    it.each(NOT_A_ZIP)(
      'answers an .apkg that is %s with the unreadable-deck answer and renders nothing',
      async (_label, bytes) => {
        const res = await post(route, bytes, 'deck.apkg');

        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ message: UNREADABLE_APKG_MESSAGE });
        expect(renderDocument).not.toHaveBeenCalled();
        expect(renderPreviewImage).not.toHaveBeenCalled();
      }
    );

    it('answers a .colpkg that is not a zip the same way', async () => {
      const res = await post(route, PNG_HEAD, 'Profile.colpkg');

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ message: UNREADABLE_APKG_MESSAGE });
    });

    it.each([
      ['an .apkg', 'deck.apkg'],
      ['a .colpkg', 'Profile.colpkg'],
    ])('still opens a real deck sent as %s', async (_label, filename) => {
      const res = await post(route, buildTinyApkg(), filename);

      expect(res.status).toBe(200);
    });

    it('still opens a real deck that starts with the spanning marker', async () => {
      const deck = behindPrefix(
        Buffer.from([0x50, 0x4b, 0x07, 0x08]),
        buildTinyApkg()
      );

      const res = await post(route, deck, 'deck.apkg');

      expect(res.status).toBe(200);
    });
  });

  it('records a refused print as invalid_apkg, as an unreadable deck was before', async () => {
    await post('/api/apkg/pdf', PNG_HEAD, 'deck.apkg');

    const failures = track.mock.calls.filter(
      ([event]) => event === 'pdf_export_failed'
    );
    expect(failures).toEqual([
      [
        'pdf_export_failed',
        expect.objectContaining({
          props: expect.objectContaining({ reason: 'invalid_apkg' }),
        }),
      ],
    ]);
  });

  it('prints a real deck for a free user with their print left', async () => {
    locals.current = FREE;

    const res = await post('/api/apkg/pdf', buildTinyApkg(), 'deck.apkg');

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
  });

  it.each([
    ['signed out', {}],
    ['free', FREE],
  ])(
    'refuses a non-zip .apkg on the CSV export for a %s visitor',
    async (_label, who) => {
      locals.current = who;

      const res = await post('/api/apkg/csv', PNG_HEAD, 'deck.apkg');

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ message: UNREADABLE_APKG_MESSAGE });
    }
  );

  it('exports a real deck to CSV for a signed-out visitor', async () => {
    locals.current = {};

    const res = await post('/api/apkg/csv', buildTinyApkg(), 'deck.apkg');

    expect(res.status).toBe(200);
    expect(await res.text()).toContain('What is 2 + 2?');
  });

  describe('/api/apkg/import', () => {
    it.each(NOT_A_ZIP)(
      'answers an .apkg that is %s with the unreadable-deck answer and starts no job',
      async (_label, bytes) => {
        const res = await post('/api/apkg/import', bytes, 'deck.apkg');

        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ message: UNREADABLE_APKG_MESSAGE });
        expect(await db('jobs').count({ n: '*' })).toEqual([{ n: 0 }]);
      }
    );

    it.each([
      ['free', FREE],
      ['paying', PAYING],
    ])(
      'passes a real deck from a %s user on to the Notion step',
      async (_label, who) => {
        locals.current = who;

        const res = await post(
          '/api/apkg/import',
          buildTinyApkg(),
          'deck.apkg'
        );

        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({
          message: 'Notion is not connected.',
        });
      }
    );
  });
});
