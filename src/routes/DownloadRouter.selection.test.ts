import { vi } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { AddressInfo } from 'node:net';
import knex, { Knex } from 'knex';
import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { unzipSync } from 'fflate';

const database = vi.hoisted(() => ({ current: null as Knex | null }));
const send = vi.hoisted(() => vi.fn());
const track = vi.hoisted(() => vi.fn());

vi.mock('../data_layer', () => ({
  getDatabase: () => database.current,
}));

vi.mock('@aws-sdk/client-s3', async () => {
  const actual =
    await vi.importActual<typeof import('@aws-sdk/client-s3')>(
      '@aws-sdk/client-s3'
    );
  return {
    ...actual,
    S3Client: vi.fn().mockImplementation(function () {
      return { send };
    }),
  };
});

vi.mock('../services/events/track', () => ({ track }));

vi.mock('./middleware/configureUserLocal', () => ({
  configureUserLocal: async (
    req: express.Request,
    res: express.Response
  ): Promise<void> => {
    const owner = req.headers['x-test-owner'];
    if (typeof owner === 'string') {
      res.locals.owner = Number(owner);
    }
  },
}));

import DownloadRouter, { SELECTIONS_PER_MINUTE } from './DownloadRouter';
import { forgetDeckSelectionCooldownsForTesting } from '../usecases/downloads/BuildDeckSelectionUseCase';
import { parseApkgNotes } from '../services/ApkgPreviewService/parseApkgNotes';
import CardOption from '../lib/parser/Settings/CardOption';
import { DeckParser } from '../lib/parser/DeckParser';
import Workspace from '../lib/parser/WorkSpace';
import { defaultJsonBody } from './middleware/jsonBodyLimits';
import {
  MERGED_MAX_BYTES,
  ZIP_MAX_BYTES,
} from '../usecases/downloads/BuildDeckSelectionUseCase';

const ALICE = 7;
const BOB = 8;
const MISSING = Symbol('missing');

type StoredObjects = Record<string, Buffer | typeof MISSING>;

let stored: StoredObjects = {};
let reportedSizes: Record<string, number> = {};

function noSuchKey(name: string) {
  return Object.assign(new Error(name), { name });
}

function useStorage(
  objects: StoredObjects,
  sizes: Record<string, number> = {}
) {
  stored = objects;
  reportedSizes = sizes;
  send.mockImplementation(async (command: unknown) => {
    const key = (command as { input: { Key: string } }).input.Key;
    const object = stored[key];
    if (command instanceof HeadObjectCommand) {
      if (object == null || object === MISSING) throw noSuchKey('NotFound');
      return { ContentLength: reportedSizes[key] ?? object.length };
    }
    if (command instanceof GetObjectCommand) {
      if (object == null || object === MISSING) throw noSuchKey('NoSuchKey');
      return { Body: Readable.from([object]), ContentLength: object.length };
    }
    throw new Error('unexpected storage command');
  });
}

async function seedUpload(owner: number, key: string, filename: string) {
  await database.current!('uploads').insert({ owner, key, filename });
}

let spoolBase: string;
let server: http.Server;
let baseUrl: string;

beforeEach(async () => {
  spoolBase = fs.mkdtempSync(path.join(os.tmpdir(), 'selection-spool-'));
  process.env.WORKSPACE_BASE = spoolBase;
  process.env.SPACES_DEFAULT_BUCKET_NAME = 'test-bucket';
  process.env.SPACES_ENDPOINT = 'https://test.spaces.example.com';
  send.mockReset();
  track.mockReset();
  forgetDeckSelectionCooldownsForTesting();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  database.current = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await database.current.schema.createTable('uploads', (table) => {
    table.increments('id');
    table.integer('owner');
    table.string('key');
    table.string('filename');
  });
  const app = express();
  app.use(defaultJsonBody());
  app.use(DownloadRouter());
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await database.current?.destroy();
  fs.rmSync(spoolBase, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function postSelection(body: unknown, owner: number | null = ALICE) {
  return fetch(`${baseUrl}/api/download/selection`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(owner == null ? {} : { 'x-test-owner': String(owner) }),
    },
    body: JSON.stringify(body),
  });
}

function getSelection(token: string, owner: number | null = ALICE) {
  return fetch(`${baseUrl}/api/download/selection/${token}`, {
    headers: {
      Accept: 'application/json',
      ...(owner == null ? {} : { 'x-test-owner': String(owner) }),
    },
  });
}

function zipEntries(bytes: ArrayBuffer): Record<string, string> {
  const entries = unzipSync(new Uint8Array(bytes));
  return Object.fromEntries(
    Object.entries(entries).map(([name, data]) => [
      name,
      Buffer.from(data).toString(),
    ])
  );
}

describe('POST /api/download/selection', () => {
  it('asks a signed-out caller to sign in', async () => {
    const response = await postSelection(
      { keys: ['a.apkg'], format: 'zip' },
      null
    );

    expect(response.status).toBe(401);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['no keys', { keys: [], format: 'zip' }],
    [
      '21 keys',
      {
        keys: Array.from({ length: 21 }, (_, i) => `deck-${i}.apkg`),
        format: 'zip',
      },
    ],
    ['a key that is not a deck', { keys: ['notes.zip'], format: 'zip' }],
    ['the same key twice', { keys: ['a.apkg', 'a.apkg'], format: 'zip' }],
    ['an unknown format', { keys: ['a.apkg'], format: 'tar' }],
    ['a key that is not a string', { keys: [12], format: 'zip' }],
  ])('refuses %s', async (_label, body) => {
    const response = await postSelection(body);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: 'invalid_selection' });
  });

  it('answers 404 without touching storage when any key belongs to someone else', async () => {
    await seedUpload(ALICE, 'alice.apkg', 'Alice deck.apkg');
    await seedUpload(BOB, 'bob.apkg', 'Bob deck.apkg');
    useStorage({
      'alice.apkg': Buffer.from('a'),
      'bob.apkg': Buffer.from('b'),
    });

    const response = await postSelection({
      keys: ['alice.apkg', 'bob.apkg'],
      format: 'zip',
    });

    expect(response.status).toBe(404);
    expect(send).not.toHaveBeenCalled();
  });

  it('builds a zip of the selected decks, numbering repeated names', async () => {
    await seedUpload(ALICE, 'one.apkg', 'Biology.apkg');
    await seedUpload(ALICE, 'two.apkg', 'Biology.apkg');
    await seedUpload(ALICE, 'three.apkg', 'Pharmacology.apkg');
    useStorage({
      'one.apkg': Buffer.from('first'),
      'two.apkg': Buffer.from('second'),
      'three.apkg': Buffer.from('third'),
    });

    const created = await postSelection({
      keys: ['one.apkg', 'two.apkg', 'three.apkg'],
      format: 'zip',
    });
    const body = await created.json();

    expect(created.status).toBe(200);
    expect(body).toMatchObject({
      filename: '2anki-3-decks.zip',
      included: [
        { key: 'one.apkg', name: 'Biology' },
        { key: 'two.apkg', name: 'Biology' },
        { key: 'three.apkg', name: 'Pharmacology' },
      ],
      missing: [],
    });
    const download = await getSelection(body.token);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-disposition')).toContain(
      '2anki-3-decks.zip'
    );
    const bytes = await download.arrayBuffer();
    expect(download.headers.get('content-length')).toBe(
      String(bytes.byteLength)
    );
    expect(zipEntries(bytes)).toEqual({
      'Biology.apkg': 'first',
      'Biology (2).apkg': 'second',
      'Pharmacology.apkg': 'third',
    });
  });

  it('leaves out a deck storage no longer has and names it', async () => {
    await seedUpload(ALICE, 'kept.apkg', 'Kept.apkg');
    await seedUpload(ALICE, 'gone.apkg', 'Gone.apkg');
    useStorage({ 'kept.apkg': Buffer.from('kept'), 'gone.apkg': MISSING });

    const created = await postSelection({
      keys: ['kept.apkg', 'gone.apkg'],
      format: 'zip',
    });
    const body = await created.json();

    expect(body).toMatchObject({
      filename: '2anki-1-decks.zip',
      included: [{ key: 'kept.apkg', name: 'Kept' }],
      missing: [{ key: 'gone.apkg', name: 'Gone', reason: 'missing' }],
    });
  });

  it('answers 422 with the missing decks when none are stored', async () => {
    await seedUpload(ALICE, 'gone.apkg', 'Gone.apkg');
    useStorage({ 'gone.apkg': MISSING });

    const response = await postSelection({
      keys: ['gone.apkg'],
      format: 'zip',
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      code: 'nothing_to_download',
      missing: [{ key: 'gone.apkg', name: 'Gone', reason: 'missing' }],
    });
  });

  it('answers 422 for one deck to combine when the other is gone', async () => {
    await seedUpload(ALICE, 'kept.apkg', 'Kept.apkg');
    await seedUpload(ALICE, 'gone.apkg', 'Gone.apkg');
    useStorage({ 'kept.apkg': Buffer.from('kept'), 'gone.apkg': MISSING });

    const response = await postSelection({
      keys: ['kept.apkg', 'gone.apkg'],
      format: 'merged',
    });

    expect(response.status).toBe(422);
  });

  it.each([
    ['zip', ZIP_MAX_BYTES],
    ['merged', MERGED_MAX_BYTES],
  ])(
    'answers 413 before reading any deck when a %s selection is over its cap',
    async (format, cap) => {
      await seedUpload(ALICE, 'big.apkg', 'Big.apkg');
      await seedUpload(ALICE, 'small.apkg', 'Small.apkg');
      useStorage(
        { 'big.apkg': Buffer.from('b'), 'small.apkg': Buffer.from('s') },
        { 'big.apkg': cap, 'small.apkg': 1 }
      );

      const response = await postSelection({
        keys: ['big.apkg', 'small.apkg'],
        format,
      });

      expect(response.status).toBe(413);
      expect(await response.json()).toEqual({
        code: 'too_large',
        limitBytes: cap,
        bytes: cap + 1,
      });
      expect(
        send.mock.calls.filter(
          ([command]) => command instanceof GetObjectCommand
        )
      ).toHaveLength(0);
    }
  );

  it('answers 429 once a user has asked for more builds a minute than allowed, cooldown refusals included', async () => {
    await seedUpload(ALICE, 'one.apkg', 'One.apkg');
    useStorage({ 'one.apkg': Buffer.from('first') });
    const body = { keys: ['one.apkg'], format: 'zip' };

    const statuses: number[] = [];
    for (let attempt = 0; attempt <= SELECTIONS_PER_MINUTE; attempt += 1) {
      statuses.push((await postSelection(body)).status);
    }
    const otherUser = await postSelection(body, BOB);

    expect(statuses).toEqual([
      200,
      ...Array.from({ length: SELECTIONS_PER_MINUTE - 1 }, () => 503),
      429,
    ]);
    expect(otherUser.status).toBe(404);
  });
});

describe('GET /api/download/selection/:token', () => {
  async function builtSelection(): Promise<string> {
    await seedUpload(ALICE, 'one.apkg', 'One.apkg');
    useStorage({ 'one.apkg': Buffer.from('one') });
    const created = await postSelection({ keys: ['one.apkg'], format: 'zip' });
    return (await created.json()).token;
  }

  it('sends the file once, records the download and then deletes it', async () => {
    const token = await builtSelection();

    const first = await getSelection(token);
    await first.arrayBuffer();
    await vi.waitFor(() =>
      expect(fs.readdirSync(path.join(spoolBase, 'download-spool'))).toEqual([])
    );
    const second = await getSelection(token);

    expect(first.status).toBe(200);
    expect(second.status).toBe(404);
    expect(track).toHaveBeenCalledWith('deck_downloaded', {
      userId: ALICE,
      props: { selection: 'zip', deck_count: 1 },
    });
  });

  it('does not send one user’s selection to another', async () => {
    const token = await builtSelection();

    const response = await getSelection(token, BOB);

    expect(response.status).toBe(404);
  });

  it('shows the expired page to a browser for an unknown token', async () => {
    const response = await fetch(
      `${baseUrl}/api/download/selection/00000000-0000-4000-8000-000000000000`,
      { headers: { Accept: 'text/html', 'x-test-owner': String(ALICE) } }
    );

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('text/html');
  });

  it('sends a signed-out browser to the login page', async () => {
    const response = await fetch(
      `${baseUrl}/api/download/selection/00000000-0000-4000-8000-000000000000`,
      { headers: { Accept: 'text/html' }, redirect: 'manual' }
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toContain('/login');
  });
});

const describeWithPython = process.env.SKIP_CREATE_DECK
  ? describe.skip
  : describe;

async function buildDeck(name: string, contents: string): Promise<Buffer> {
  const parser = new DeckParser({
    name,
    settings: new CardOption({}),
    files: [{ name, contents: Buffer.from(contents) }],
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
  return parser.tryExperimental();
}

describeWithPython('POST /api/download/selection with format merged', () => {
  it('combines the decks into one deck with each under 2anki', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'time').mockImplementation(() => {});
    await seedUpload(ALICE, 'volcanoes.apkg', 'Volcanoes.apkg');
    await seedUpload(ALICE, 'rivers.apkg', 'Rivers.apkg');
    useStorage({
      'volcanoes.apkg': await buildDeck(
        'Volcanoes.txt',
        '# Volcanoes\n- Magma - molten rock below the surface\n'
      ),
      'rivers.apkg': await buildDeck(
        'Rivers.txt',
        '# Rivers\n- Delta - where a river meets the sea\n- Source - where it starts\n'
      ),
    });

    const created = await postSelection({
      keys: ['volcanoes.apkg', 'rivers.apkg'],
      format: 'merged',
    });
    const body = await created.json();
    const download = await getSelection(body.token);
    const { notes } = await parseApkgNotes(
      Buffer.from(await download.arrayBuffer())
    );

    expect(body).toMatchObject({ filename: '2anki-2-decks.apkg', missing: [] });
    expect(download.status).toBe(200);
    expect(notes).toHaveLength(3);
  });
});
