import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';

vi.mock('../../lib/conversionPool', async (importActual) => {
  const actual =
    await importActual<typeof import('../../lib/conversionPool')>();
  const worker = await import('../../usecases/uploads/worker');
  return {
    ...actual,
    runUploadGeneration: worker.runUploadGenerationInWorker,
  };
});

vi.mock('../../data_layer', async (importActual) => {
  const actual = await importActual<typeof import('../../data_layer')>();
  const { default: knex } = await import('knex');
  const database = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  return { ...actual, getDatabase: () => database };
});

const recordedEvents = vi.hoisted(
  () => [] as { name: string; props: Record<string, unknown> }[]
);

vi.mock('../../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({
    record: (event: { name: string; props: Record<string, unknown> }) => {
      recordedEvents.push({ name: event.name, props: event.props });
    },
    flushDurable: () => Promise.resolve(),
  }),
  resetEventsSinkForTesting: () => undefined,
}));

import UploadController from './UploadController';
import UploadService from '../../services/UploadService';
import type NotionService from '../../services/NotionService';
import type JobRepository from '../../data_layer/JobRepository';
import type UsersRepository from '../../data_layer/UsersRepository';
import type { IUploadRepository } from '../../data_layer/UploadRespository';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import { fakeUploadServiceDeps } from '../../test/fakes/uploadServiceDeps';

const OWNER = 4242;

const COLON_LIST = [
  'Osmosis: water moving toward more solute',
  'Diffusion: particles spreading out',
  'Active transport: moving against the gradient',
].join('\n');

const EMPTY_DECK_RESPONSE = {
  status: 400,
  body: {
    code: 'empty_export',
    message:
      'No cards were found in this file. Most files need a toggle-list (Notion) or a question/answer pair to become cards. See common problems for the formats that work.',
    filename: 'Golden Colon.txt',
    docsLink: '/documentation/help/common-problems',
    empty_reason: 'no_toggles',
    reading: {
      kind: 'document',
      words: 16,
      headings: 0,
      listItems: 0,
      tables: 0,
      toggles: 0,
      images: 0,
    },
    rescue: [],
  },
};

interface Population {
  locals: Record<string, unknown>;
  cookies: Record<string, string>;
  headers: Record<string, string>;
}

const signedOutPassHolderWithRecoveryToken: Population = {
  locals: { subscriber: true, passKind: '24h', anonymousPassId: 7 },
  cookies: { anon_id: 'golden-anon' },
  headers: {
    'x-pass-token': 'golden-pass-token',
    'x-recovery-token': '0b6f2c1e-3a4d-4e5f-8a9b-1c2d3e4f5a6b',
  },
};

const signedInFree: Population = {
  locals: { owner: OWNER, patreon: false, subscriber: false },
  cookies: { token: 'session', anon_id: 'golden-anon' },
  headers: {},
};

let population: Population = signedInFree;
let server: http.Server;
let baseUrl: string;
let uploadBase: string;
const originalUploadBase = process.env.UPLOAD_BASE;

function goldenController(): UploadController {
  const users = {
    getCardUsage: () =>
      Promise.resolve({
        cards_used: 0,
        month_started_at: new Date('2026-10-01T00:00:00Z'),
      }),
    getCardOptions: () => Promise.resolve(null),
  } as unknown as UsersRepository;
  const service = new UploadService(
    {} as IUploadRepository,
    {} as JobRepository,
    users,
    ...fakeUploadServiceDeps()
  );
  return new UploadController(service, {} as unknown as NotionService);
}

beforeAll(async () => {
  uploadBase = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-text-golden-'));
  process.env.UPLOAD_BASE = uploadBase;
  const app = express();
  app.use(cookieParser());
  app.post(
    '/api/upload/file',
    (_req, res, next) => {
      res.locals.requestId = 'golden-request';
      Object.assign(res.locals, population.locals);
      next();
    },
    (req, res) => {
      goldenController().file(req, res);
    }
  );
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(uploadBase, { recursive: true, force: true });
  if (originalUploadBase == null) {
    delete process.env.UPLOAD_BASE;
  } else {
    process.env.UPLOAD_BASE = originalUploadBase;
  }
});

beforeEach(() => {
  __resetFeatureFlagModuleForTests();
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: () => Promise.resolve(null),
      set: () => Promise.resolve(null),
    },
  });
  recordedEvents.length = 0;
});

async function uploadColonList(who: Population) {
  population = who;
  const form = new FormData();
  form.append(
    'pakker',
    new Blob([COLON_LIST], { type: 'text/plain' }),
    'Golden Colon.txt'
  );
  const cookie = Object.entries(who.cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
  const response = await fetch(`${baseUrl}/api/upload/file`, {
    method: 'POST',
    body: form,
    redirect: 'manual',
    headers: { ...who.headers, cookie },
  });
  return { status: response.status, body: await response.json() };
}

describe('a text upload the parser makes no cards from, full response', () => {
  it('answers a signed-out pass holder with the empty-deck body and records one failure with the line shape', async () => {
    const result = await uploadColonList(signedOutPassHolderWithRecoveryToken);

    expect(result).toEqual(EMPTY_DECK_RESPONSE);
    expect(
      recordedEvents.filter((event) => event.name === 'conversion_failed')
    ).toEqual([
      {
        name: 'conversion_failed',
        props: expect.objectContaining({
          reason: 'empty_deck',
          input_format: 'txt',
          empty_reason: 'no_toggles',
          text_line_shape: 'colon',
          text_line_count_bucket: '2-9',
        }),
      },
    ]);
  }, 20_000);

  it('answers a signed-in free user with the same empty-deck body', async () => {
    const result = await uploadColonList(signedInFree);

    expect(result).toEqual(EMPTY_DECK_RESPONSE);
  }, 20_000);
});
