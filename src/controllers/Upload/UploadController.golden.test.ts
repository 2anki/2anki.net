import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import multer from 'multer';
import jwt from 'jsonwebtoken';
import { strToU8, zipSync } from 'fflate';

const s3Puts = vi.hoisted(() => [] as string[]);
const s3Objects = vi.hoisted(() => new Map<string, Buffer>());
const bridgeDecks = vi.hoisted(
  () => [] as { name: string; cards: { name: string; tags: string[] }[] }[]
);

vi.mock('@aws-sdk/client-s3', async (importActual) => {
  const actual = await importActual<typeof import('@aws-sdk/client-s3')>();
  class RecordingS3Client {
    async send(command: { input?: { Key?: string; Body?: unknown } }) {
      const key = command.input?.Key ?? '';
      if (command instanceof actual.PutObjectCommand) {
        s3Puts.push(key);
        s3Objects.set(key, Buffer.from(command.input?.Body as Buffer));
      }
      if (command instanceof actual.GetObjectCommand && s3Objects.has(key)) {
        const bytes = s3Objects.get(key) as Buffer;
        return { Body: { transformToByteArray: async () => bytes } };
      }
      if (command instanceof actual.DeleteObjectCommand) {
        s3Objects.delete(key);
      }
      return {};
    }
  }
  return { ...actual, S3Client: RecordingS3Client };
});

const passCredits = vi.hoisted(() => ({
  spentUsd: 0,
  readFails: false,
  resumeSkipsBalanceCheck: false,
}));

vi.mock(
  '../../data_layer/createAnonymousPassCreditReaders',
  async (importActual) => {
    const actual =
      await importActual<
        typeof import('../../data_layer/createAnonymousPassCreditReaders')
      >();
    return {
      createAnonymousPassCreditReaders: (
        ...args: Parameters<typeof actual.createAnonymousPassCreditReaders>
      ) => ({
        ...actual.createAnonymousPassCreditReaders(...args),
        passCostSince: () =>
          passCredits.readFails
            ? Promise.reject(new Error('golden: pass spend read failed'))
            : Promise.resolve(passCredits.spentUsd),
      }),
    };
  }
);

vi.mock('../../lib/anki/CardGenerator', () => ({
  __esModule: true,
  default: class FakePythonCardGenerator {
    constructor(private readonly currentDirectory: string) {}
    async run(): Promise<string> {
      const deckInfo = JSON.parse(
        fs.readFileSync(
          path.join(this.currentDirectory, 'deck_info.json'),
          'utf8'
        )
      ) as (typeof bridgeDecks)[number][];
      bridgeDecks.push(...deckInfo);
      const cards = deckInfo.reduce((sum, deck) => sum + deck.cards.length, 0);
      const apkgPath = path.join(this.currentDirectory, 'golden.apkg');
      fs.writeFileSync(apkgPath, `golden-apkg cards=${cards}`);
      return apkgPath;
    }
  },
}));

vi.mock('../../lib/conversionPool', async (importActual) => {
  const actual =
    await importActual<typeof import('../../lib/conversionPool')>();
  const worker = await import('../../usecases/uploads/worker');
  return {
    ...actual,
    runUploadGeneration: worker.runUploadGenerationInWorker,
  };
});

const claudeReplies = vi.hoisted(() => ({
  conversion: '',
  preview: '',
  vision: '',
}));
const claudeCalls = vi.hoisted(() => ({ count: 0, prompts: [] as string[] }));

vi.mock('@anthropic-ai/sdk', async (importActual) => {
  const actual = await importActual<typeof import('@anthropic-ai/sdk')>();
  const reply = (text: string) => ({
    model: 'claude-golden',
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 100, output_tokens: 50 },
  });
  const isVisionRequest = (params: {
    messages: { content: unknown }[];
  }): boolean =>
    params.messages.some(
      (message) =>
        Array.isArray(message.content) &&
        message.content.some(
          (block: { type?: string }) => block.type === 'image'
        )
    );
  class StubAnthropic {
    messages = {
      stream: (params: { messages: unknown }) => {
        claudeCalls.count += 1;
        claudeCalls.prompts.push(JSON.stringify(params.messages));
        const stream = {
          on: () => stream,
          finalMessage: () => Promise.resolve(reply(claudeReplies.conversion)),
        };
        return stream;
      },
      create: (params: { messages: { content: unknown }[] }) => {
        claudeCalls.count += 1;
        claudeCalls.prompts.push(JSON.stringify(params.messages));
        return Promise.resolve(
          reply(
            isVisionRequest(params)
              ? claudeReplies.vision
              : claudeReplies.preview
          )
        );
      },
    };
  }
  return { ...actual, default: StubAnthropic };
});

vi.mock('node:child_process', async (importActual) => {
  const actual = await importActual<typeof import('node:child_process')>();
  const { EventEmitter } = await import('node:events');
  function spawnDeckBridge(deckInfoPath: string) {
    const proc = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });
    const deckInfo = JSON.parse(
      fs.readFileSync(deckInfoPath, 'utf8')
    ) as (typeof bridgeDecks)[number][];
    bridgeDecks.push(...deckInfo);
    const cards = deckInfo.reduce((sum, deck) => sum + deck.cards.length, 0);
    const apkgPath = path.join(path.dirname(deckInfoPath), 'golden.apkg');
    fs.writeFileSync(apkgPath, `golden-apkg cards=${cards}`);
    setImmediate(() => {
      proc.stdout.emit('data', Buffer.from(`${apkgPath}\n`));
      proc.emit('close', 0);
    });
    return proc;
  }
  const spawn = (
    command: string,
    args: readonly string[] = [],
    options: Record<string, unknown> = {}
  ) =>
    args[0]?.endsWith('create_deck.py') === true
      ? spawnDeckBridge(args[1])
      : actual.spawn(command, args, options);
  return { ...actual, spawn };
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

const driveDownload = vi.hoisted(() => ({ body: '' as string | Buffer }));
const connectorFetch = vi.hoisted(() => ({ body: null as Buffer | null }));

vi.mock(
  '../../services/observability/instrumentedAxios',
  async (importActual) => {
    const actual =
      await importActual<
        typeof import('../../services/observability/instrumentedAxios')
      >();
    return {
      ...actual,
      default: {
        ...actual.default,
        get: (
          ...args: Parameters<typeof actual.default.get>
        ): ReturnType<typeof actual.default.get> =>
          args[0] === 'mcp' && connectorFetch.body != null
            ? (Promise.resolve({
                data: connectorFetch.body,
              }) as ReturnType<typeof actual.default.get>)
            : args[0] === 'google_drive' || args[0] === 'dropbox'
              ? (Promise.resolve({
                  data: Buffer.from(driveDownload.body),
                }) as ReturnType<typeof actual.default.get>)
              : actual.default.get(...args),
      },
    };
  }
);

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
import { subdeckCardListFile } from '../../services/mcp/subdeckCardList';
import { EmptyDeckError } from '../../usecases/jobs/EmptyDeckError';
import type NotionService from '../../services/NotionService';
import type JobRepository from '../../data_layer/JobRepository';
import type UsersRepository from '../../data_layer/UsersRepository';
import type { IUploadRepository } from '../../data_layer/UploadRespository';
import type Uploads from '../../data_layer/public/Uploads';
import type { IFeatureFlagsRepository } from '../../data_layer/FeatureFlagsRepository';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import { LIMIT_WALL_PASS_FIRST_FLAG } from '../../lib/featureFlags/limitWallPassFirst';
import { fakeUploadServiceDeps } from '../../test/fakes/uploadServiceDeps';
import { PhotoToFlashcardsUseCase } from '../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import type { IEventsRepository } from '../../data_layer/EventsRepository';
import { getDatabase } from '../../data_layer';
import RequireAllowedOrigin from '../../routes/middleware/RequireAllowedOrigin';
import { tellUploadOwner } from '../../routes/middleware/tellUploadOwner';
import { anonIdMiddleware } from '../../routes/middleware/anonIdMiddleware';
import { InMemoryHeldDeckRepository } from '../../data_layer/HeldDeckRepository';
import {
  ClaimHeldDeckUseCase,
  MAX_PLAN_HOLDS,
  planHoldKey,
} from '../../usecases/uploads/ClaimHeldDeckUseCase';
import { MonthlyLimitError } from '../../usecases/users/CheckMonthlyCardLimitUseCase';
import {
  McpToolsService,
  type JobLister,
} from '../../services/mcp/McpToolsService';
import ApkgPreviewService from '../../services/ApkgPreviewService/ApkgPreviewService';
import { buildMcpServer } from '../../services/mcp/McpServerFactory';
import type DownloadService from '../../services/DownloadService';
import type { UploadedFile } from '../../lib/storage/types';
import { AnonymousPassRepository } from '../../data_layer/AnonymousPassRepository';
import { AiPreviewResumeController } from './AiPreviewResumeController';
import { ResumeAnonymousAiPreviewUseCase } from '../../usecases/uploads/ResumeAnonymousAiPreviewUseCase';
import { getCheckoutSessionBinding } from '../../usecases/checkout/getCheckoutSessionBinding';
import StorageHandler from '../../lib/storage/StorageHandler';
import { getAiBudgetStatus } from '../../lib/claude/aiSpendGuard';

const SMALL_DECK_CARDS = 5;
const LARGE_DECK_CARDS = 120;
const OWNER = 4242;
const SESSION_SECRET = 'golden-session-secret';
const ALLOWED_ORIGIN = 'https://2anki.net';
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

const AI_CARDS = [
  { q: 'What is a golden test?', a: 'A snapshot of what users get back' },
  { q: 'What does it guard?', a: 'The upload response for each population' },
  { q: 'Who reads it?', a: 'Every PR that touches uploads' },
];
const CLAUDE_REPLIES = {
  conversion: JSON.stringify([{ deck: 'Golden Small', cards: AI_CARDS }]),
  preview: JSON.stringify(AI_CARDS.map(({ q, a }) => ({ front: q, back: a }))),
  vision: JSON.stringify([{ deck: 'Golden Photo', cards: AI_CARDS }]),
};

function notionToggleExport(title: string, cardCount: number): string {
  const toggles = Array.from(
    { length: cardCount },
    (_, i) =>
      `<ul class="toggle"><li><details open=""><summary>Question ${i + 1}</summary><p>Answer ${i + 1}</p></details></li></ul>`
  ).join('');
  return `<html><head><title>${title}</title></head><body><article class="page sans"><header><h1 class="page-title">${title}</h1></header><div class="page-body">${toggles}</div></article></body></html>`;
}

const UNICODE_CARD_LIST = [
  'front,back',
  ...Array.from(
    { length: LARGE_DECK_CARDS },
    (_, i) => `Begriff ${i + 1} 細胞,Bedeutung ${i + 1} клетка`
  ),
  '',
].join('\r\n');

const UPLOADS = {
  small: {
    filename: 'Golden Small.html',
    body: notionToggleExport('Golden Small', SMALL_DECK_CARDS),
    type: 'text/html',
  },
  large: {
    filename: 'Golden Large.html',
    body: notionToggleExport('Golden Large', LARGE_DECK_CARDS),
    type: 'text/html',
  },
  prose: {
    filename: 'Golden Prose.txt',
    body: 'Osmosis moves water across a membrane toward the side with more solute, and it keeps going until both sides balance.',
    type: 'text/plain',
  },
  proseMarkdown: {
    filename: 'Golden Prose.md',
    body: 'Osmosis moves water across a membrane toward the side with more solute, and it keeps going until both sides balance.',
    type: 'text/markdown',
  },
  colonList: {
    filename: 'Golden Colon.txt',
    body: 'Osmosis:water moving toward more solute\nDiffusion:particles spreading out\nActive transport:moving against the gradient',
    type: 'text/plain',
  },
  termList: {
    filename: 'Golden Terms.txt',
    body: 'Osmosis: water moving toward more solute\nDiffusion: particles spreading out\nActive transport: moving against the gradient',
    type: 'text/plain',
  },
  photo: {
    filename: 'Golden Photo.png',
    body: ONE_PIXEL_PNG,
    type: 'image/png',
  },
  unicodeList: {
    filename: 'Golden Unicode.csv',
    body: Buffer.from(UNICODE_CARD_LIST, 'utf8'),
    type: 'text/csv',
  },
  unicodeListUtf16: {
    filename: 'Golden Unicode.csv',
    body: Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from(UNICODE_CARD_LIST, 'utf16le'),
    ]),
    type: 'text/csv',
  },
  zipWithImage: {
    filename: 'Golden Quiz.zip',
    body: Buffer.from(
      zipSync({
        'Golden Large.html': strToU8(
          notionToggleExport('Golden Large', LARGE_DECK_CARDS)
        ),
        'quiz.png': ONE_PIXEL_PNG,
      })
    ),
    type: 'application/zip',
  },
};

interface Population {
  locals: Record<string, unknown>;
  cookies: Record<string, string>;
  headers: Record<string, string>;
  cardsUsed: number;
  flags: Record<string, boolean>;
  fields?: Record<string, string>;
  photosUsedThisMonth?: number;
  previewReply?: string;
  realAuth?: boolean;
  mintsAnonId?: boolean;
  passSpentUsd?: number;
  passCreditsReadFails?: boolean;
  alsoUploads?: keyof typeof UPLOADS;
  accountCardOptions?: Record<string, string>;
}

const signedOut: Population = {
  locals: {},
  cookies: { anon_id: 'golden-anon' },
  headers: {},
  cardsUsed: 0,
  flags: {},
};

const PASS_FIRST_ANON = 'golden-pass-first';

const signedOutPassFirstArm: Population = {
  ...signedOut,
  cookies: { anon_id: PASS_FIRST_ANON },
  flags: { [LIMIT_WALL_PASS_FIRST_FLAG]: true },
};

const signedInFree: Population = {
  locals: { owner: OWNER, patreon: false, subscriber: false },
  cookies: { token: 'session', anon_id: 'golden-anon' },
  headers: {},
  cardsUsed: 0,
  flags: {},
};

const signedOutPassHolderWithRecoveryToken: Population = {
  ...signedOut,
  locals: { subscriber: true, passKind: '24h', anonymousPassId: 7 },
  headers: {
    'x-pass-token': 'golden-pass-token',
    'x-recovery-token': '0b6f2c1e-3a4d-4e5f-8a9b-1c2d3e4f5a6b',
  },
};

const cases: [string, keyof typeof UPLOADS, Population][] = [
  ['signed-out under the anonymous cap', 'small', signedOut],
  ['signed-out over the cap', 'large', signedOut],
  [
    'signed-out over the cap, pass-first test on, pass-first arm',
    'large',
    signedOutPassFirstArm,
  ],
  [
    'signed-out over the cap, pass-first test on, control arm',
    'large',
    { ...signedOut, flags: { [LIMIT_WALL_PASS_FIRST_FLAG]: true } },
  ],
  [
    'signed-out over the cap, no anon id',
    'large',
    { ...signedOut, cookies: {} },
  ],
  [
    'signed-out over the cap, anon id cookie minted on the upload itself',
    'large',
    { ...signedOut, cookies: {}, mintsAnonId: true },
  ],
  [
    'signed-out with an expired session cookie, under the cap',
    'small',
    {
      ...signedOut,
      cookies: { token: 'expired-session', anon_id: 'golden-anon' },
    },
  ],
  [
    'signed-out with an expired session cookie, over the cap',
    'large',
    {
      ...signedOut,
      cookies: { token: 'expired-session', anon_id: 'golden-anon' },
    },
  ],
  [
    'signed-out with an expired session cookie, over the cap, no anon id',
    'large',
    {
      ...signedOut,
      cookies: { token: 'expired-session' },
    },
  ],
  [
    'signed-out with an expired session cookie, over the cap, no anon id, pass-first wall on',
    'large',
    {
      ...signedOut,
      cookies: { token: 'expired-session' },
      flags: { [LIMIT_WALL_PASS_FIRST_FLAG]: true },
    },
  ],
  [
    'signed-out pass holder with an expired session cookie',
    'large',
    {
      ...signedOut,
      cookies: { token: 'expired-session', anon_id: 'golden-anon' },
      locals: { subscriber: true, passKind: '24h', anonymousPassId: 7 },
      headers: { 'x-pass-token': 'golden-pass-token' },
    },
  ],
  ['signed-in free under the monthly limit', 'small', signedInFree],
  [
    'signed-in free whose upload exceeds the monthly limit',
    'large',
    signedInFree,
  ],
  [
    'signed-in free with 10 cards left this month',
    'large',
    { ...signedInFree, cardsUsed: 90 },
  ],
  [
    'signed-in free with the monthly limit used up',
    'small',
    { ...signedInFree, cardsUsed: 100 },
  ],
  [
    'paying subscriber',
    'large',
    {
      ...signedInFree,
      locals: { owner: OWNER, patreon: false, subscriber: true },
      cardsUsed: 100,
    },
  ],
  [
    'lifetime (patreon) user',
    'large',
    {
      ...signedInFree,
      locals: { owner: OWNER, patreon: true, subscriber: false },
      cardsUsed: 100,
    },
  ],
  [
    'signed-in pass holder',
    'large',
    {
      ...signedInFree,
      locals: {
        owner: OWNER,
        patreon: false,
        subscriber: true,
        passKind: '24h',
      },
      cardsUsed: 100,
    },
  ],
  [
    'signed-out pass holder',
    'large',
    {
      ...signedOut,
      locals: { subscriber: true, passKind: '24h', anonymousPassId: 7 },
      headers: { 'x-pass-token': 'golden-pass-token' },
    },
  ],
  [
    'signed-out pass holder with a recovery token',
    'large',
    signedOutPassHolderWithRecoveryToken,
  ],
];

const AI_ON = { 'claude-ai-flashcards': 'true' };
const PAYING_OWNER = 4343;
const PASS_SESSION_ID = 'cs_golden_pass';
const LOCALS_PASS_ID = 7;
const FREE_SESSION = jwt.sign({ userId: OWNER }, SESSION_SECRET);
const PAYING_SESSION = jwt.sign({ userId: PAYING_OWNER }, SESSION_SECRET);
const SIGNED_OUT_SESSION = jwt.sign(
  { userId: OWNER, session: 'signed-out' },
  SESSION_SECRET
);

const aiCases: [string, keyof typeof UPLOADS, Population][] = [
  [
    'paying subscriber with AI on',
    'small',
    {
      ...signedInFree,
      locals: { owner: OWNER, patreon: false, subscriber: true },
      fields: AI_ON,
    },
  ],
  [
    'lifetime (patreon) user with AI on',
    'small',
    {
      ...signedInFree,
      locals: { owner: OWNER, patreon: true, subscriber: false },
      fields: AI_ON,
    },
  ],
  [
    'signed-in pass holder with AI on',
    'small',
    {
      ...signedInFree,
      locals: {
        owner: OWNER,
        patreon: false,
        subscriber: true,
        passKind: '24h',
      },
      fields: AI_ON,
    },
  ],
  ['signed-in free with AI on', 'small', { ...signedInFree, fields: AI_ON }],
  ['signed-out with AI on', 'small', { ...signedOut, fields: AI_ON }],
  [
    'signed-out with AI on, no sample came back',
    'small',
    { ...signedOut, fields: AI_ON, previewReply: '[]' },
  ],
  [
    'signed-out with AI on, over the cap',
    'large',
    { ...signedOut, fields: AI_ON },
  ],
  [
    'signed-out with AI on, no sample came back, over the cap',
    'large',
    { ...signedOut, fields: AI_ON, previewReply: '[]' },
  ],
  [
    'signed-out with AI on, over the cap, anon id cookie minted on the upload itself',
    'large',
    { ...signedOut, cookies: {}, mintsAnonId: true, fields: AI_ON },
  ],
  [
    'signed-out with AI on, no sample came back, over the cap, anon id cookie minted on the upload itself',
    'large',
    {
      ...signedOut,
      cookies: {},
      mintsAnonId: true,
      fields: AI_ON,
      previewReply: '[]',
    },
  ],
  [
    'signed-out with AI on, no anon id',
    'small',
    { ...signedOut, cookies: {}, fields: AI_ON },
  ],
  [
    'signed-out pass holder with AI on',
    'small',
    {
      ...signedOut,
      locals: {
        subscriber: true,
        passKind: '24h',
        anonymousPassId: LOCALS_PASS_ID,
      },
      headers: { 'x-pass-token': 'golden-pass-token' },
      fields: AI_ON,
    },
  ],
  [
    'signed-out pass holder with AI on, AI credits spent',
    'small',
    {
      ...signedOut,
      locals: {
        subscriber: true,
        passKind: '24h',
        anonymousPassId: LOCALS_PASS_ID,
      },
      headers: { 'x-pass-token': 'golden-pass-token' },
      fields: AI_ON,
      passSpentUsd: 1000,
    },
  ],
];

const photoCases: [string, keyof typeof UPLOADS, Population][] = [
  [
    'signed-in free photo upload',
    'photo',
    { ...signedInFree, photosUsedThisMonth: 0 },
  ],
  [
    'signed-in free photo upload with the monthly photo quota used up',
    'photo',
    { ...signedInFree, photosUsedThisMonth: 5 },
  ],
  [
    'paying subscriber photo upload past the free photo quota',
    'photo',
    {
      ...signedInFree,
      locals: { owner: OWNER, patreon: false, subscriber: true },
      photosUsedThisMonth: 5,
    },
  ],
  ['signed-out photo upload', 'photo', signedOut],
];

const realAuthCases: [string, keyof typeof UPLOADS, Population][] = [
  [
    'real session: signed-in free under the monthly limit',
    'small',
    { ...signedOut, realAuth: true, cookies: { token: FREE_SESSION } },
  ],
  [
    'real session: paying subscriber with AI on',
    'small',
    {
      ...signedOut,
      realAuth: true,
      cookies: { token: PAYING_SESSION },
      fields: AI_ON,
    },
  ],
  [
    'real session: signed out since, over the cap',
    'large',
    {
      ...signedOut,
      realAuth: true,
      cookies: { token: SIGNED_OUT_SESSION, anon_id: 'golden-anon' },
    },
  ],
  [
    'real pass token: lapsed, signed-out over the cap',
    'large',
    {
      ...signedOut,
      realAuth: true,
      headers: { 'x-pass-token': 'cs_golden_lapsed' },
    },
  ],
  [
    'real pass token: lapsed, signed-out over the cap with AI on',
    'large',
    {
      ...signedOut,
      realAuth: true,
      headers: { 'x-pass-token': 'cs_golden_lapsed' },
      fields: AI_ON,
    },
  ],
  [
    'real pass token: signed-out Day Pass holder',
    'large',
    {
      ...signedOut,
      realAuth: true,
      headers: { 'x-pass-token': PASS_SESSION_ID },
    },
  ],
  [
    'real pass token: signed-out Day Pass holder with AI on',
    'small',
    {
      ...signedOut,
      realAuth: true,
      headers: { 'x-pass-token': PASS_SESSION_ID },
      fields: AI_ON,
    },
  ],
  [
    'real middleware: origin not on the allowlist',
    'small',
    {
      ...signedOut,
      realAuth: true,
      headers: { origin: 'https://not-2anki.example' },
    },
  ],
];

function inMemoryFlags(
  values: Record<string, boolean>
): IFeatureFlagsRepository {
  return {
    getAll: () => Promise.resolve([]),
    get: (key: string) => Promise.resolve(values[key] ?? null),
    set: () => Promise.resolve(null),
  };
}

const cardUsageCharges: number[] = [];

function inMemoryUsers(initialCardsUsed: number): UsersRepository {
  let cardsUsed = initialCardsUsed;
  return {
    getCardUsage: () =>
      Promise.resolve({
        cards_used: cardsUsed,
        month_started_at: new Date('2026-10-01T00:00:00Z'),
      }),
    incrementCardUsage: (_owner: number, count: number) => {
      cardsUsed += count;
      cardUsageCharges.push(count);
      return Promise.resolve(1);
    },
    addCardUsageWithinLimit(
      this: { incrementCardUsage: (owner: never, count: number) => unknown },
      owner: never,
      count: number
    ) {
      return Promise.resolve(this.incrementCardUsage(owner, count)).then(
        () => true
      );
    },
    getCardOptions: () =>
      Promise.resolve(population.accountCardOptions ?? null),
  } as unknown as UsersRepository;
}

function inMemoryUploads(): IUploadRepository {
  const unsupported = () => Promise.reject(new Error('not used by upload'));
  return {
    deleteUpload: () => Promise.resolve(1),
    getUploadsByOwner: () => Promise.resolve([] as Uploads[]),
    findByIdAndOwner: () => Promise.resolve(null),
    findConnectorDeckByObjectId: () => Promise.resolve(null),
    findByKey: () => Promise.resolve(null),
    findAllByObjectIdAndOwner: () => Promise.resolve([] as Uploads[]),
    update: () => Promise.resolve([] as Uploads[]),
    getLastUploadForUser: () => Promise.resolve(null),
    getLastReconvertibleUpload: () => Promise.resolve(null),
    findByOwnerAndDedupeKey: () => Promise.resolve(null),
    insertNativeDeck: unsupported,
    insertNotionDeck: unsupported,
    insertConvertedDeck: unsupported,
  };
}

interface JobTimeline {
  title: string;
  type: string;
  statuses: string[];
  outcome?: string;
}

const jobTimelines: JobTimeline[] = [];
let settleJob: () => void = () => undefined;

function inMemoryJobs(): JobRepository {
  const byId = new Map<string, JobTimeline>();
  const settle = (id: string, outcome: string) => {
    const timeline = byId.get(id);
    if (timeline != null) {
      timeline.outcome = outcome.replaceAll(id, '<job-id>');
    }
    settleJob();
  };
  return {
    create: (id: string, _owner: string, title: string, type: string) => {
      const timeline = { title, type, statuses: [] };
      byId.set(id, timeline);
      jobTimelines.push(timeline);
      return Promise.resolve();
    },
    updateJobStatus: (
      id: string,
      _owner: string,
      status: string,
      reason?: string
    ) => {
      byId.get(id)?.statuses.push(status);
      if (status === 'failed') {
        settle(id, `failed: ${reason ?? ''}`);
      }
      return Promise.resolve();
    },
    findJobById: (id: string) =>
      Promise.resolve(byId.has(id) ? { id, object_id: id } : null),
    deleteJob: (id: string) => {
      settle(id, 'moved to My Decks');
      return Promise.resolve();
    },
  } as unknown as JobRepository;
}

function inMemoryPhotoEvents(photosUsedThisMonth: number): IEventsRepository {
  return {
    countByNameForUser: () => Promise.resolve(photosUsedThisMonth),
  } as unknown as IEventsRepository;
}

async function seedAuthDatabase() {
  const database = getDatabase();
  await database.schema.createTable('users', (t) => {
    t.integer('id').primary();
    t.text('email').notNullable();
    t.boolean('patreon').defaultTo(false);
    t.boolean('email_verified').defaultTo(false);
    t.timestamp('created_at').defaultTo(database.fn.now());
  });
  await database.schema.createTable('access_tokens', (t) => {
    t.integer('owner').notNullable();
    t.text('token').notNullable();
    t.timestamp('created_at').defaultTo(database.fn.now());
  });
  await database.schema.createTable('subscriptions', (t) => {
    t.increments('id').primary();
    t.text('email');
    t.text('linked_email');
    t.boolean('active').defaultTo(false);
    t.text('payload');
    t.timestamp('created_at').defaultTo(database.fn.now());
  });
  await database.schema.createTable('user_passes', (t) => {
    t.increments('id').primary();
    t.integer('user_id').notNullable();
    t.text('kind').notNullable();
    t.timestamp('expires_at').notNullable();
    t.text('stripe_payment_intent_id');
  });
  await database.schema.createTable('anonymous_passes', (t) => {
    t.increments('id').primary();
    t.text('stripe_session_id').notNullable();
    t.text('kind').notNullable();
    t.timestamp('expires_at').notNullable();
    t.text('payment_intent_id');
    t.integer('claimed_by_user_id');
    t.text('buyer_email_hash');
    t.timestamp('activated_at');
  });
  await database.schema.createTable('dropbox_uploads', (t) => {
    t.increments('id').primary();
    for (const column of ['icon', 'dropbox_id', 'link', 'linkType', 'name']) {
      t.text(column);
    }
    t.integer('bytes');
    t.boolean('isDir');
    t.integer('owner');
  });
  await database.schema.createTable('google_drive_uploads', (t) => {
    t.text('id').primary();
    for (const column of [
      'description',
      'embedUrl',
      'iconUrl',
      'lastEditedUtc',
      'mimeType',
      'name',
      'organizationDisplayName',
      'parentId',
      'serviceId',
      'sizeBytes',
      'type',
      'url',
    ]) {
      t.text(column);
    }
    t.integer('owner');
  });
  await database('users').insert([
    { id: OWNER, email: 'free@example.com', patreon: false },
    {
      id: PAYING_OWNER,
      email: 'paying@example.com',
      patreon: false,
      email_verified: true,
    },
  ]);
  await database('access_tokens').insert([
    { owner: OWNER, token: FREE_SESSION },
    { owner: PAYING_OWNER, token: PAYING_SESSION },
  ]);
  await database('subscriptions').insert({
    email: 'paying@example.com',
    active: true,
  });
  const dayFromNow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await database('anonymous_passes').insert({
    stripe_session_id: PASS_SESSION_ID,
    kind: '24h',
    expires_at: dayFromNow,
    payment_intent_id: 'pi_golden',
    activated_at: new Date(),
  });
  await database('anonymous_passes').insert({
    id: LOCALS_PASS_ID,
    stripe_session_id: 'cs_golden_locals_pass',
    kind: '24h',
    expires_at: dayFromNow,
    payment_intent_id: 'pi_golden_locals',
    activated_at: new Date(),
  });
}

const CLIENT_HEADERS = [
  'location',
  'file-name',
  'content-disposition',
  'access-control-expose-headers',
];

const RESET_ON_PARAM = /reset_on=\d{4}-\d{2}-01T00%3A00%3A00\.000Z/;

function withoutResetDate(text: string): string {
  return text.replace(RESET_ON_PARAM, 'reset_on=<next-month>');
}

function clientHeaders(response: Response): Record<string, string> {
  const picked: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    const userFacing =
      (name.startsWith('x-') && name !== 'x-powered-by') ||
      CLIENT_HEADERS.includes(name);
    if (userFacing) {
      picked[name] =
        name === 'x-download-key' ? '<download-key>' : withoutResetDate(value);
    }
  });
  return Object.fromEntries(
    Object.entries(picked).sort(([a], [b]) => a.localeCompare(b))
  );
}

async function clientBody(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    const body = (await response.json()) as Record<string, unknown>;
    return typeof body.jobId === 'string'
      ? { ...body, jobId: '<job-id>' }
      : body;
  }
  if (response.headers.get('content-disposition')?.startsWith('attachment')) {
    return { apkg: await response.text() };
  }
  return { text: withoutResetDate(await response.text()) };
}

let population: Population = signedOut;
let server: http.Server;
let baseUrl: string;
let uploadBase: string;
const GOLDEN_ENV: Record<string, string | undefined> = {
  SKIP_CREATE_DECK: undefined,
  SPACES_ENDPOINT: 'https://golden-storage.invalid',
  SPACES_DEFAULT_BUCKET_NAME: 'golden-bucket',
  SECRET: SESSION_SECRET,
  STRIPE_KEY: undefined,
  LOCAL_DEV: undefined,
};
const originalEnv = Object.fromEntries(
  [...Object.keys(GOLDEN_ENV), 'UPLOAD_BASE'].map((key) => [
    key,
    process.env[key],
  ])
);

function applyEnv(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) {
    if (value == null) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

function storedObjectKind(key: string): string {
  if (key.startsWith('held/')) {
    return 'held source file';
  }
  return key.startsWith('recover/') ? 'recovery copy' : 'deck';
}

let heldDecks = new InMemoryHeldDeckRepository();

function goldenService(): UploadService {
  return new UploadService(
    inMemoryUploads(),
    inMemoryJobs(),
    inMemoryUsers(population.cardsUsed),
    ...fakeUploadServiceDeps({
      photoToFlashcards: new PhotoToFlashcardsUseCase(
        inMemoryPhotoEvents(population.photosUsedThisMonth ?? 0)
      ),
      heldDeck: heldDecks,
    })
  );
}

function goldenController(): UploadController {
  return new UploadController(goldenService(), {} as unknown as NotionService);
}

const checkoutMetadata = new Map<string, Record<string, string>>();
const stubStripe = {
  checkout: {
    sessions: {
      retrieve: (sessionId: string) =>
        Promise.resolve({ metadata: checkoutMetadata.get(sessionId) ?? {} }),
    },
  },
} as unknown as Parameters<typeof getCheckoutSessionBinding>[0];

function goldenResumeController(): AiPreviewResumeController {
  return new AiPreviewResumeController(
    new ResumeAnonymousAiPreviewUseCase(
      heldDecks,
      new StorageHandler(),
      goldenService(),
      new AnonymousPassRepository(getDatabase()),
      (sessionId) => getCheckoutSessionBinding(stubStripe, sessionId),
      {
        isExhausted: async (anonymousPassId) =>
          !passCredits.resumeSkipsBalanceCheck &&
          (await getAiBudgetStatus({ anonymousPassId })).exhausted,
      }
    )
  );
}

beforeAll(async () => {
  await seedAuthDatabase();
  uploadBase = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-golden-'));
  applyEnv({ ...GOLDEN_ENV, UPLOAD_BASE: uploadBase });
  const app = express();
  app.use(cookieParser());
  app.post(
    '/api/upload/file',
    (req, res, next) => {
      res.locals.requestId = 'golden-request';
      if (population.realAuth === true) {
        return RequireAllowedOrigin(req, res, () =>
          tellUploadOwner(req, res, next)
        );
      }
      Object.assign(res.locals, population.locals);
      if (population.mintsAnonId === true) {
        return anonIdMiddleware(req, res, next);
      }
      next();
    },
    (req, res) => {
      goldenController().file(req, res);
    }
  );
  app.post(
    '/api/upload/google_drive',
    (req, res, next) => {
      res.locals.requestId = 'golden-request';
      Object.assign(res.locals, population.locals);
      if (population.mintsAnonId === true) {
        return anonIdMiddleware(req, res, next);
      }
      next();
    },
    multer().none(),
    (req, res) => goldenController().googleDrive(req, res)
  );
  app.post(
    '/api/upload/dropbox',
    (req, res, next) => {
      res.locals.requestId = 'golden-request';
      Object.assign(res.locals, population.locals);
      next();
    },
    multer().none(),
    (req, res) => goldenController().dropbox(req, res)
  );
  app.post(
    '/api/upload/ai-preview/resume',
    (req, res, next) => {
      res.locals.requestId = 'golden-request';
      if (population.realAuth === true) {
        return RequireAllowedOrigin(req, res, next);
      }
      Object.assign(res.locals, population.locals);
      next();
    },
    (req, res) => goldenResumeController().resume(req, res)
  );
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(uploadBase, { recursive: true, force: true });
  applyEnv(originalEnv);
});

async function resetGoldenRun() {
  await getDatabase()('google_drive_uploads').del();
  await getDatabase()('dropbox_uploads').del();
  __resetFeatureFlagModuleForTests();
  heldDecks = new InMemoryHeldDeckRepository();
  checkoutMetadata.clear();
  passCredits.spentUsd = 0;
  passCredits.readFails = false;
  passCredits.resumeSkipsBalanceCheck = false;
  s3Objects.clear();
  s3Puts.length = 0;
  bridgeDecks.length = 0;
  claudeCalls.count = 0;
  claudeCalls.prompts.length = 0;
  connectorFetch.body = null;
  cardUsageCharges.length = 0;
  jobTimelines.length = 0;
  recordedEvents.length = 0;
}

afterEach(resetGoldenRun);

async function upload(file: keyof typeof UPLOADS, who: Population) {
  population = who;
  passCredits.spentUsd = who.passSpentUsd ?? 0;
  passCredits.readFails = who.passCreditsReadFails === true;
  __setFeatureFlagDependencies({ repository: inMemoryFlags(who.flags) });
  Object.assign(claudeReplies, CLAUDE_REPLIES, {
    preview: who.previewReply ?? CLAUDE_REPLIES.preview,
  });
  const form = new FormData();
  for (const [name, value] of Object.entries(who.fields ?? {})) {
    form.append(name, value);
  }
  form.append(
    'pakker',
    new Blob([UPLOADS[file].body], { type: UPLOADS[file].type }),
    UPLOADS[file].filename
  );
  if (who.alsoUploads != null) {
    const second = UPLOADS[who.alsoUploads];
    form.append(
      'pakker',
      new Blob([second.body], { type: second.type }),
      second.filename
    );
  }
  const cookie = Object.entries(who.cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
  const jobSettled = new Promise<void>((resolve) => {
    settleJob = resolve;
  });
  const response = await fetch(`${baseUrl}/api/upload/file`, {
    method: 'POST',
    body: form,
    redirect: 'manual',
    headers: {
      ...(who.realAuth === true ? { origin: ALLOWED_ORIGIN } : {}),
      ...who.headers,
      ...(cookie === '' ? {} : { cookie }),
    },
  });
  return goldenResult(response, jobSettled);
}

async function goldenResult(response: Response, jobSettled: Promise<void>) {
  const status = response.status;
  const contentType = (response.headers.get('content-type') ?? '').split(
    ';'
  )[0];
  const headers = clientHeaders(response);
  const body = await clientBody(response);
  if (status === 202) {
    await jobSettled;
  }
  return {
    status,
    contentType,
    headers,
    body,
    ...(jobTimelines.length > 0 ? { backgroundJobs: [...jobTimelines] } : {}),
    storedObjects: s3Puts.map(storedObjectKind),
    cardsCharged: [...cardUsageCharges],
  };
}

async function dropboxImport(file: keyof typeof UPLOADS, who: Population) {
  population = who;
  __setFeatureFlagDependencies({ repository: inMemoryFlags(who.flags) });
  driveDownload.body = UPLOADS[file].body;
  const form = new FormData();
  form.append(
    'files',
    JSON.stringify([
      {
        id: 'golden-dropbox-file',
        name: UPLOADS[file].filename,
        bytes: Buffer.byteLength(UPLOADS[file].body),
        icon: '',
        isDir: false,
        link: 'https://dl.dropboxusercontent.com/golden-dropbox-link',
        linkType: 'direct',
      },
    ])
  );
  const cookie = Object.entries(who.cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
  const jobSettled = new Promise<void>((resolve) => {
    settleJob = resolve;
  });
  const response = await fetch(`${baseUrl}/api/upload/dropbox`, {
    method: 'POST',
    body: form,
    redirect: 'manual',
    headers: cookie === '' ? {} : { cookie },
  });
  return goldenResult(response, jobSettled);
}

async function driveImport(file: keyof typeof UPLOADS, who: Population) {
  population = who;
  __setFeatureFlagDependencies({ repository: inMemoryFlags(who.flags) });
  driveDownload.body = UPLOADS[file].body;
  const form = new FormData();
  form.append(
    'files',
    JSON.stringify([
      {
        id: 'golden-drive-file',
        name: UPLOADS[file].filename,
        mimeType: UPLOADS[file].type,
        sizeBytes: Buffer.byteLength(UPLOADS[file].body),
      },
    ])
  );
  form.append('googleDriveAuth', 'golden-drive-token');
  const cookie = Object.entries(who.cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
  const jobSettled = new Promise<void>((resolve) => {
    settleJob = resolve;
  });
  const response = await fetch(`${baseUrl}/api/upload/google_drive`, {
    method: 'POST',
    body: form,
    redirect: 'manual',
    headers: cookie === '' ? {} : { cookie },
  });
  return goldenResult(response, jobSettled);
}

const driveCases: [string, keyof typeof UPLOADS, Population][] = [
  ['signed-out Google Drive import over the cap', 'large', signedOut],
  [
    'signed-out Google Drive import over the cap, no anon id',
    'large',
    { ...signedOut, cookies: {} },
  ],
  [
    'signed-out Google Drive import over the cap, anon id cookie minted on the import itself',
    'large',
    { ...signedOut, cookies: {}, mintsAnonId: true },
  ],
];

describe('what each population gets back from a Google Drive import', () => {
  it.each(driveCases)(
    '%s',
    async (_label, file, who) => {
      expect(await driveImport(file, who)).toMatchSnapshot();
    },
    20_000
  );
});

describe('what each population gets back from /api/upload/file', () => {
  it.each(cases)(
    '%s',
    async (_label, file, who) => {
      expect(await upload(file, who)).toMatchSnapshot();
    },
    20_000
  );
});

describe('a signed-out upload held over the cap', () => {
  it('says the anon id cookie was minted on this request, so the browser may not keep it', async () => {
    const result = await upload('large', {
      ...signedOut,
      cookies: {},
      mintsAnonId: true,
    });
    expect(result.body).toMatchObject({ kind: 'held', cookieMinted: true });
  });

  it('says nothing about the cookie when the browser presented its anon id', async () => {
    const result = await upload('large', { ...signedOut, mintsAnonId: true });
    expect(result.body).toMatchObject({ kind: 'held' });
    expect(result.body).not.toHaveProperty('cookieMinted');
  });
});

describe('a held deck after the preview cards test ended', () => {
  it('holds the full deck and keeps no first cards for a visitor from the former treatment arm, with the old flag row still on', async () => {
    const result = await upload('large', {
      ...signedOut,
      flags: { anonymous_preview_cards: true },
      headers: { 'x-recovery-token': '5c4b3a29-1e0d-4f8a-9b7c-6d5e4f3a2b1c' },
    });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      kind: 'held',
      cardCount: 21,
      cardsHeldBack: LARGE_DECK_CARDS - 21,
      totalCards: LARGE_DECK_CARDS,
      deckName: 'Golden Large',
      savedForHours: 24,
      dayPassCard: true,
    });
    expect(result.storedObjects).toEqual(['held source file']);
  });
});

describe('a plan hold claimed after paying', () => {
  const chosenOptions = {
    deckName: 'Golden Chosen Name',
    'global-tags': 'golden-tag',
    reversed: 'true',
  };

  async function claimAsSubscriber() {
    bridgeDecks.length = 0;
    population = {
      ...signedInFree,
      locals: { owner: OWNER, patreon: false, subscriber: true },
      accountCardOptions: population.accountCardOptions,
    };
    const claim = new ClaimHeldDeckUseCase(
      heldDecks,
      new StorageHandler(),
      goldenService()
    );
    const claimed = await claim.execute({
      anonId: null,
      owner: String(OWNER),
      paying: true,
      requestId: 'golden-claim',
    });
    return { claimed, deck: bridgeDecks[0] };
  }

  async function holdThenClaimAsSubscriber(
    before: () => void = () => undefined
  ) {
    await upload('large', {
      ...signedInFree,
      cardsUsed: 90,
      fields: chosenOptions,
    });
    before();
    return claimAsSubscriber();
  }

  function connectorTools(): McpToolsService {
    return new McpToolsService(
      { getJobsByOwner: () => Promise.resolve([]) } as JobLister,
      {} as DownloadService,
      new ApkgPreviewService(),
      (req, res) => goldenService().handleUpload(req, res),
      new StorageHandler(),
      { persist: (_owner, objectId) => Promise.resolve(objectId) },
      {} as PhotoToFlashcardsUseCase,
      {} as UsersRepository,
      {
        holdForPlan: (owner, file, cardCount, cardOptions, requestId) =>
          goldenService().holdConnectorDeckForPlan(
            owner,
            file,
            cardCount,
            cardOptions,
            requestId
          ),
        hasWaitingHold: (owner) => goldenService().hasConnectorPlanHold(owner),
        holdPartForPlan: (owner, file, delivered, heldBack, options, id) =>
          goldenService().holdConnectorPartForPlan(
            owner,
            file,
            delivered,
            heldBack,
            options,
            id
          ),
      }
    );
  }

  it('builds the full deck with the deck name, tags and note options of the upload', async () => {
    const { claimed, deck } = await holdThenClaimAsSubscriber();

    expect(claimed).toMatchObject({
      kind: 'plan',
      cardCount: LARGE_DECK_CARDS,
      deckName: 'Golden Chosen Name.apkg',
    });
    expect(deck.name).toBe('Golden Chosen Name');
    expect(deck.cards[0].tags).toContain('golden-tag');
    expect(deck.cards[0].name).toContain('Answer 1');
  }, 20_000);

  it('builds a hold saved without options from the account settings, as before', async () => {
    const { claimed, deck } = await holdThenClaimAsSubscriber(() => {
      heldDecks.rows[0].card_options = null;
    });

    expect(claimed).toMatchObject({
      kind: 'plan',
      cardCount: LARGE_DECK_CARDS,
      deckName: 'Golden Large.apkg',
    });
    expect(deck.name).toBe('Golden Large');
    expect(deck.cards[0].tags).not.toContain('golden-tag');
    expect(deck.cards[0].name).toContain('Question 1');
  }, 20_000);

  it('builds a connector create_deck hold under its deck name, not its first card', async () => {
    population = { ...signedInFree, cardsUsed: 90 };
    __setFeatureFlagDependencies({ repository: inMemoryFlags({}) });
    const cards = Array.from({ length: 15 }, (_, i) => ({
      front: `Front ${i + 1}`,
      back: `Back ${i + 1}`,
    }));

    await connectorTools().createDeck(
      cards,
      'Golden Connector Deck',
      { tags: ['connector-tag'] },
      String(OWNER),
      { owner: OWNER, patreon: false, subscriber: false }
    );
    const { claimed, deck } = await claimAsSubscriber();

    expect(claimed).toMatchObject({ kind: 'plan', cardCount: 15 });
    expect(deck.name).toBe('Golden Connector Deck');
    expect(deck.cards[0].tags).toContain('connector-tag');
  }, 20_000);

  it('builds a connector convert_to_deck hold with its tags and note type', async () => {
    population = { ...signedInFree, cardsUsed: 90 };
    __setFeatureFlagDependencies({ repository: inMemoryFlags({}) });
    const text = Array.from(
      { length: 15 },
      (_, i) => `## Question ${i + 1}\n\nAnswer ${i + 1}`
    ).join('\n\n');

    await connectorTools().convertToDeck(
      { text, options: { tags: ['convert-tag'], noteType: 'input' } },
      String(OWNER),
      { owner: OWNER, patreon: false, subscriber: false }
    );
    expect(heldDecks.rows[0].card_options).toMatchObject({
      'global-tags': 'convert-tag',
      'enable-input': 'true',
    });
    const { claimed, deck } = await claimAsSubscriber();

    expect(claimed).toMatchObject({ kind: 'plan', cardCount: 15 });
    expect(deck.cards[0].tags).toContain('convert-tag');
  }, 20_000);

  it('never runs Claude when a free upload with AI on is claimed after paying', async () => {
    await upload('large', { ...signedInFree, cardsUsed: 90, fields: AI_ON });
    expect(heldDecks.rows[0].card_options ?? {}).not.toHaveProperty(
      'claude-ai-flashcards'
    );
    claudeCalls.count = 0;

    const { claimed } = await claimAsSubscriber();

    expect(claimed).toMatchObject({
      kind: 'plan',
      cardCount: LARGE_DECK_CARDS,
    });
    expect(claudeCalls.count).toBe(0);
  }, 20_000);

  it('never runs Claude on a claim when the account has AI switched on', async () => {
    await upload('large', { ...signedInFree, cardsUsed: 90 });
    claudeCalls.count = 0;
    bridgeDecks.length = 0;
    population = {
      ...signedInFree,
      locals: { owner: OWNER, patreon: false, subscriber: true },
      accountCardOptions: AI_ON,
    };

    const claimed = await new ClaimHeldDeckUseCase(
      heldDecks,
      new StorageHandler(),
      goldenService()
    ).execute({
      anonId: null,
      owner: String(OWNER),
      paying: true,
      requestId: 'golden-claim',
    });

    expect(claimed).toMatchObject({
      kind: 'plan',
      cardCount: LARGE_DECK_CARDS,
    });
    expect(claudeCalls.count).toBe(0);
  }, 20_000);

  it('builds every deck held for the plan in one claim', async () => {
    await upload('large', {
      ...signedInFree,
      cardsUsed: 90,
      fields: { deckName: 'Golden First' },
    });
    await upload('large', {
      ...signedInFree,
      cardsUsed: 90,
      fields: { deckName: 'Golden Second' },
    });

    const { claimed } = await claimAsSubscriber();

    expect(claimed).toMatchObject({ kind: 'plan', alsoClaimed: 1 });
    expect(bridgeDecks.map((deck) => deck.name).sort()).toEqual([
      'Golden First',
      'Golden Second',
    ]);
    expect(heldDecks.rows.every((row) => row.claimed_at != null)).toBe(true);
  }, 20_000);

  async function seedWaitingPlanHolds(count: number): Promise<string[]> {
    const keys: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const storageKey = `held/waiting-${i}`;
      s3Objects.set(
        storageKey,
        Buffer.from(notionToggleExport(`Waiting ${i}`, 3))
      );
      const row = await heldDecks.insert({
        storageKey,
        anonId: planHoldKey(String(OWNER)),
        filename: `Waiting ${i}.html`,
        cardCount: 3,
        cardsHeldBack: 1,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });
      row.created_at = new Date(Date.now() - (count - i) * 60_000);
      keys.push(storageKey);
    }
    return keys;
  }

  function waitingPlanHolds() {
    return heldDecks.rows.filter(
      (row) => row.anon_id === planHoldKey(String(OWNER))
    );
  }

  it('makes room for a new plan hold by evicting the oldest row and its file', async () => {
    const keys = await seedWaitingPlanHolds(MAX_PLAN_HOLDS);

    const result = await upload('large', { ...signedInFree, cardsUsed: 90 });

    expect(result.headers).toMatchObject({ 'x-held-for-plan': '1' });
    expect(waitingPlanHolds()).toHaveLength(MAX_PLAN_HOLDS);
    expect(waitingPlanHolds().map((row) => row.filename)).toEqual([
      'Waiting 1.html',
      'Waiting 2.html',
      'Waiting 3.html',
      'Waiting 4.html',
      'Golden Large.html',
    ]);
    expect(s3Objects.has(keys[0])).toBe(false);
    expect(s3Objects.has(keys[1])).toBe(true);
  }, 20_000);

  it.each([
    [7, 3],
    [4, 0],
  ])(
    'with %i waiting holds, a new plan hold evicts the oldest %i',
    async (waiting, evictedCount) => {
      const keys = await seedWaitingPlanHolds(waiting);

      await upload('large', { ...signedInFree, cardsUsed: 90 });

      const kept = Math.min(waiting + 1, MAX_PLAN_HOLDS);
      expect(waitingPlanHolds()).toHaveLength(kept);
      expect(waitingPlanHolds()[kept - 1].filename).toBe('Golden Large.html');
      expect(keys.filter((key) => !s3Objects.has(key))).toEqual(
        keys.slice(0, evictedCount)
      );
    },
    20_000
  );

  it('keeps every old plan hold when storing the new one fails', async () => {
    const keys = await seedWaitingPlanHolds(MAX_PLAN_HOLDS);
    vi.spyOn(heldDecks, 'insert').mockRejectedValueOnce(
      new Error('connection reset')
    );

    const result = await upload('large', { ...signedInFree, cardsUsed: 90 });

    expect(result.headers).not.toHaveProperty('x-held-for-plan');
    expect(waitingPlanHolds()).toHaveLength(MAX_PLAN_HOLDS);
    expect(keys.every((key) => s3Objects.has(key))).toBe(true);
  }, 20_000);

  it('saves a Dropbox import cut at the limit without its link or file list', async () => {
    const result = await dropboxImport('large', {
      ...signedInFree,
      cardsUsed: 90,
    });

    expect(result.headers).toMatchObject({ 'x-held-for-plan': '1' });
    expect(heldDecks.rows).toHaveLength(1);
    const held = JSON.stringify(heldDecks.rows[0].card_options ?? {});
    expect(held).not.toContain('golden-dropbox-link');
    expect(held).not.toContain('golden-dropbox-file');
  }, 20_000);

  it('still saves the new plan hold when eviction fails', async () => {
    await seedWaitingPlanHolds(MAX_PLAN_HOLDS);
    vi.spyOn(heldDecks, 'findClaimable').mockRejectedValueOnce(
      new Error('connection reset')
    );

    const result = await upload('large', { ...signedInFree, cardsUsed: 90 });

    expect(result.headers).toMatchObject({ 'x-held-for-plan': '1' });
    expect(waitingPlanHolds()).toHaveLength(MAX_PLAN_HOLDS + 1);
  }, 20_000);

  it('saves the deck of a pass-first claim with no free cards left at the cap', async () => {
    await seedWaitingPlanHolds(MAX_PLAN_HOLDS);
    await upload('large', signedOutPassFirstArm);
    population = { ...signedInFree, cardsUsed: 100 };

    await expect(
      new ClaimHeldDeckUseCase(
        heldDecks,
        new StorageHandler(),
        goldenService(),
        () => Promise.resolve(true)
      ).execute({
        anonId: PASS_FIRST_ANON,
        owner: String(OWNER),
        paying: false,
        requestId: 'golden-signup-claim',
      })
    ).rejects.toBeInstanceOf(MonthlyLimitError);

    expect(waitingPlanHolds()).toHaveLength(MAX_PLAN_HOLDS);
    expect(waitingPlanHolds()[MAX_PLAN_HOLDS - 1]).toMatchObject({
      card_count: 0,
      cards_held_back: LARGE_DECK_CARDS,
      claimed_at: null,
    });
    expect(
      waitingPlanHolds().some((row) => row.filename === 'Waiting 0.html')
    ).toBe(false);
  }, 20_000);

  it('builds the extra decks without Claude when the account has AI on', async () => {
    await upload('large', { ...signedInFree, cardsUsed: 90 });
    await upload('large', { ...signedInFree, cardsUsed: 90 });
    claudeCalls.count = 0;
    population = { ...signedInFree, accountCardOptions: AI_ON };

    const { claimed } = await claimAsSubscriber();

    expect(claimed).toMatchObject({ kind: 'plan', alsoClaimed: 1 });
    expect(bridgeDecks).toHaveLength(2);
    expect(claudeCalls.count).toBe(0);
  }, 20_000);

  it('never runs image quiz vision on a claimed ZIP when the account has it on', async () => {
    await upload('zipWithImage', { ...signedInFree, cardsUsed: 90 });
    expect(heldDecks.rows).toHaveLength(1);
    claudeCalls.count = 0;
    population = {
      ...signedInFree,
      accountCardOptions: { 'image-quiz-html-to-anki': 'true' },
    };

    const { claimed } = await claimAsSubscriber();

    expect(claimed).toMatchObject({
      kind: 'plan',
      cardCount: LARGE_DECK_CARDS,
    });
    expect(claudeCalls.count).toBe(0);
  }, 20_000);

  it('saves a Drive import cut at the limit without its token or file list', async () => {
    await driveImport('large', { ...signedInFree, cardsUsed: 90 });

    expect(heldDecks.rows).toHaveLength(1);
    const held = JSON.stringify(heldDecks.rows[0].card_options ?? {});
    expect(held).not.toContain('golden-drive-token');
    expect(held).not.toContain('golden-drive-file');
    expect(heldDecks.rows[0].card_options ?? {}).not.toHaveProperty(
      'googleDriveAuth'
    );
    expect(heldDecks.rows[0].card_options ?? {}).not.toHaveProperty('files');
  }, 20_000);

  it('releases the free month, not the preview, to a control sign-up while the pass-first test runs', async () => {
    await upload('large', {
      ...signedOut,
      flags: { [LIMIT_WALL_PASS_FIRST_FLAG]: true },
    });
    population = signedInFree;

    const signupClaim = await new ClaimHeldDeckUseCase(
      heldDecks,
      new StorageHandler(),
      goldenService(),
      () => Promise.resolve(true)
    ).execute({
      anonId: 'golden-anon',
      owner: String(OWNER),
      paying: false,
      requestId: 'golden-signup-claim',
    });

    expect(signupClaim).toMatchObject({
      kind: 'signup',
      cardCount: 100,
      cutAt: 'month',
      passFirstArm: 'control',
    });
  }, 20_000);

  it('releases the free month with no arm to a pass-first anon id whose deck was held before the flag went on', async () => {
    const held = await upload('large', { ...signedOutPassFirstArm, flags: {} });
    population = signedInFree;

    const signupClaim = await new ClaimHeldDeckUseCase(
      heldDecks,
      new StorageHandler(),
      goldenService(),
      () => Promise.resolve(true)
    ).execute({
      anonId: PASS_FIRST_ANON,
      owner: String(OWNER),
      paying: false,
      requestId: 'golden-signup-claim',
    });

    expect(held.body).not.toHaveProperty('passFirstArm');
    expect(signupClaim).toMatchObject({
      kind: 'signup',
      cardCount: 100,
      cutAt: 'month',
    });
    expect(signupClaim).not.toHaveProperty('passFirstArm');
  }, 20_000);

  it('keeps the options of a pass-first sign-up claim for the later plan claim', async () => {
    await upload('large', signedOutPassFirstArm);
    population = {
      ...signedInFree,
      accountCardOptions: { reversed: 'true', 'font-size': '32' },
    };
    const signupClaim = await new ClaimHeldDeckUseCase(
      heldDecks,
      new StorageHandler(),
      goldenService(),
      () => Promise.resolve(true)
    ).execute({
      anonId: PASS_FIRST_ANON,
      owner: String(OWNER),
      paying: false,
      requestId: 'golden-signup-claim',
    });
    const planHold = heldDecks.rows.find((row) =>
      row.anon_id.startsWith('plan:')
    );

    expect(signupClaim).toMatchObject({
      kind: 'signup',
      heldForPlan: true,
      cutAt: 'preview',
      cardCount: 21,
      passFirstArm: 'pass_first',
    });
    expect(planHold?.card_options).toMatchObject({
      reversed: 'true',
      'font-size': '32',
    });

    population = { ...population, accountCardOptions: { reversed: 'false' } };
    const { claimed, deck } = await claimAsSubscriber();

    expect(claimed).toMatchObject({
      kind: 'plan',
      cardCount: LARGE_DECK_CARDS,
    });
    expect(deck.cards[0].name).toContain('Answer 1');
  }, 20_000);
});

describe('a signed-out pass holder can fetch the paid deck again', () => {
  it('stores a recovery copy of the full deck under recover/', async () => {
    const result = await upload('large', signedOutPassHolderWithRecoveryToken);

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      apkg: `golden-apkg cards=${LARGE_DECK_CARDS}`,
    });
    expect(s3Puts).toEqual([
      expect.stringMatching(/^recover\/[0-9a-f]{64}\.apkg$/),
    ]);
  }, 20_000);
});

describe('what each population gets back from an AI upload', () => {
  it.each(aiCases)(
    '%s',
    async (_label, file, who) => {
      expect(await upload(file, who)).toMatchSnapshot();
    },
    20_000
  );

  it('tells a signed-out pass holder to sign in for a top-up on a two-file batch', async () => {
    const batch = await upload('small', {
      ...signedOut,
      locals: {
        subscriber: true,
        passKind: '24h',
        anonymousPassId: LOCALS_PASS_ID,
      },
      headers: { 'x-pass-token': 'golden-pass-token' },
      fields: AI_ON,
      passSpentUsd: 1000,
      alsoUploads: 'large',
    });

    expect(batch).toMatchObject({
      status: 200,
      body: {
        kind: 'batch',
        deckCount: 2,
        warning:
          "You're out of AI credits, so this deck was built without AI. Sign in to add a one-time top-up for several more decks.",
        warningCode: 'ai-credits-exhausted',
      },
    });
  }, 20_000);
});

describe('what each population gets back from a photo upload', () => {
  it.each(photoCases)(
    '%s',
    async (_label, file, who) => {
      expect(await upload(file, who)).toMatchSnapshot();
    },
    20_000
  );
});

describe('what the real auth middleware resolves before the upload', () => {
  it.each(realAuthCases)(
    '%s',
    async (_label, file, who) => {
      expect(await upload(file, who)).toMatchSnapshot();
    },
    20_000
  );
});

const AI_PREVIEW_VISITOR: Population = {
  ...signedOut,
  fields: AI_ON,
};

const dayPassHolderOnThisBrowser: Population = {
  ...signedOut,
  realAuth: true,
  headers: { 'x-pass-token': PASS_SESSION_ID },
};

interface ResumeCase {
  previewedFirst: boolean;
  boughtOnAnonId: string;
  who: Population;
  previewed?: keyof typeof UPLOADS;
}

const resumeCases: [string, ResumeCase][] = [
  [
    'Day Pass holder resuming the AI preview this browser started',
    {
      previewedFirst: true,
      boughtOnAnonId: 'golden-anon',
      who: dayPassHolderOnThisBrowser,
    },
  ],
  [
    'Day Pass bought from another browser',
    {
      previewedFirst: true,
      boughtOnAnonId: 'another-anon',
      who: dayPassHolderOnThisBrowser,
    },
  ],
  [
    'Day Pass holder with no AI preview waiting',
    {
      previewedFirst: false,
      boughtOnAnonId: 'golden-anon',
      who: dayPassHolderOnThisBrowser,
    },
  ],
  [
    'Day Pass holder with no anon id cookie',
    {
      previewedFirst: true,
      boughtOnAnonId: 'golden-anon',
      who: { ...dayPassHolderOnThisBrowser, cookies: {} },
    },
  ],
  [
    'signed-out visitor with no pass',
    {
      previewedFirst: true,
      boughtOnAnonId: 'golden-anon',
      who: { ...signedOut, realAuth: true },
    },
  ],
  [
    'Day Pass holder resuming with the AI credits spent',
    {
      previewedFirst: true,
      boughtOnAnonId: 'golden-anon',
      who: { ...dayPassHolderOnThisBrowser, passSpentUsd: 1000 },
    },
  ],
  [
    'Day Pass holder resuming while the pass balance cannot be read',
    {
      previewedFirst: true,
      boughtOnAnonId: 'golden-anon',
      who: { ...dayPassHolderOnThisBrowser, passCreditsReadFails: true },
    },
  ],
];

async function resumeAiPreview(who: Population) {
  population = who;
  passCredits.spentUsd = who.passSpentUsd ?? 0;
  passCredits.readFails = who.passCreditsReadFails === true;
  __setFeatureFlagDependencies({ repository: inMemoryFlags(who.flags) });
  Object.assign(claudeReplies, CLAUDE_REPLIES);
  s3Puts.length = 0;
  const cookie = Object.entries(who.cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
  const response = await fetch(`${baseUrl}/api/upload/ai-preview/resume`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      ...(who.realAuth === true ? { origin: ALLOWED_ORIGIN } : {}),
      ...who.headers,
      ...(cookie === '' ? {} : { cookie }),
    },
  });
  const result = await goldenResult(response, Promise.resolve());
  return {
    ...result,
    heldPreviewsLeft: heldDecks.rows.length,
    heldObjectsLeft: [...s3Objects.keys()].filter((key) =>
      key.startsWith('held/')
    ).length,
  };
}

async function previewThenResume({
  previewedFirst,
  boughtOnAnonId,
  who,
  previewed = 'small',
}: ResumeCase) {
  checkoutMetadata.set(PASS_SESSION_ID, {
    anon_id: boughtOnAnonId,
    surface: 'ai-preview',
  });
  if (previewedFirst) {
    const preview = await upload(previewed, AI_PREVIEW_VISITOR);
    expect(preview.status).toBe(200);
  }
  return resumeAiPreview(who);
}

describe('what each population gets back from the Day Pass AI preview resume', () => {
  it.each(resumeCases)(
    '%s',
    async (_label, resumeCase) => {
      expect(await previewThenResume(resumeCase)).toMatchSnapshot();
    },
    20_000
  );

  it('bills a resumed preview once: a second resume finds nothing waiting', async () => {
    const first = await previewThenResume(resumeCases[0][1]);
    const second = await resumeAiPreview(dayPassHolderOnThisBrowser);

    expect(first.status).toBe(200);
    expect(second.status).toBe(404);
    expect(second.body).toEqual({ code: 'no_ai_preview' });
  }, 20_000);

  it('refuses a resume on spent credits and keeps the held file for a retry', async () => {
    const spent = await previewThenResume({
      previewedFirst: true,
      boughtOnAnonId: 'golden-anon',
      who: { ...dayPassHolderOnThisBrowser, passSpentUsd: 1000 },
    });

    expect(spent).toMatchObject({
      status: 402,
      body: { code: 'ai_credits_exhausted' },
      heldPreviewsLeft: 1,
      heldObjectsLeft: 1,
    });

    const retried = await resumeAiPreview(dayPassHolderOnThisBrowser);
    expect(retried.status).toBe(200);
    expect(retried.heldPreviewsLeft).toBe(0);
  }, 20_000);

  it('refuses a deck the conversion built without AI when credits ran out after the balance check', async () => {
    passCredits.resumeSkipsBalanceCheck = true;

    const spent = await previewThenResume({
      previewedFirst: true,
      boughtOnAnonId: 'golden-anon',
      who: { ...dayPassHolderOnThisBrowser, passSpentUsd: 1000 },
    });

    expect(spent).toMatchObject({
      status: 402,
      body: { code: 'ai_credits_exhausted' },
      heldPreviewsLeft: 1,
      heldObjectsLeft: 1,
    });
  }, 20_000);

  it('answers spent credits, not an empty deck, when the parser finds no cards in the held file', async () => {
    const spent = await previewThenResume({
      previewedFirst: true,
      boughtOnAnonId: 'golden-anon',
      who: { ...dayPassHolderOnThisBrowser, passSpentUsd: 1000 },
      previewed: 'prose',
    });

    expect(spent).toMatchObject({
      status: 402,
      body: { code: 'ai_credits_exhausted' },
      heldPreviewsLeft: 1,
      heldObjectsLeft: 1,
    });
  }, 20_000);
});

describe('the connector at the monthly card limit', () => {
  const cards = Array.from({ length: 15 }, (_, i) => ({
    front: `Front ${i + 1}`,
    back: `Back ${i + 1}`,
  }));
  const freeLocals = { owner: OWNER, patreon: false, subscriber: false };

  function connector(
    persisted: string[] = [],
    users: UsersRepository = {} as UsersRepository
  ): McpToolsService {
    return new McpToolsService(
      { getJobsByOwner: () => Promise.resolve([]) } as JobLister,
      {} as DownloadService,
      new ApkgPreviewService(),
      (req, res) => goldenService().handleUpload(req, res),
      new StorageHandler(),
      {
        persist: (_owner, objectId) => {
          persisted.push(objectId);
          return Promise.resolve(objectId);
        },
      },
      {} as PhotoToFlashcardsUseCase,
      users,
      {
        holdForPlan: (owner, file, cardCount, cardOptions, requestId) =>
          goldenService().holdConnectorDeckForPlan(
            owner,
            file,
            cardCount,
            cardOptions,
            requestId
          ),
        hasWaitingHold: (owner) => goldenService().hasConnectorPlanHold(owner),
        holdPartForPlan: (owner, file, delivered, heldBack, options, id) =>
          goldenService().holdConnectorPartForPlan(
            owner,
            file,
            delivered,
            heldBack,
            options,
            id
          ),
      }
    );
  }

  function atCardsUsed(cardsUsed: number) {
    population = { ...signedInFree, cardsUsed };
    __setFeatureFlagDependencies({ repository: inMemoryFlags({}) });
  }

  it('delivers the cards that fit and saves the deck for a plan', async () => {
    atCardsUsed(90);

    const result = await connector().createDeck(
      cards,
      'Golden Connector Deck',
      undefined,
      String(OWNER),
      freeLocals
    );

    const heldUntil = heldDecks.rows[0].expires_at.toISOString().slice(0, 10);
    expect(result).toMatchObject({
      kind: 'deck',
      cardCount: 10,
      cards_held_back: 5,
      cards_delivered: 10,
      summary: 'Deck ready: Golden Connector Deck. 10 of 15 cards.',
      next_step: {
        plans_url: expect.stringMatching(
          new RegExp(
            `^https://2anki\\.net/pricing/\\?ref=mcp&k=partial&a=b&held_until=${heldUntil}#claim_uid=${OWNER}\\.\\d+\\.[\\w-]{22}$`
          )
        ),
        held_until: heldUntil,
      },
    });
    expect(heldDecks.rows[0]).toMatchObject({
      card_count: 10,
      cards_held_back: 5,
      source: 'mcp',
    });
  }, 20_000);

  it('saves the whole deck for a plan when no free cards are left, and a plan releases it', async () => {
    atCardsUsed(100);
    const persisted: string[] = [];

    const result = await connector(persisted).createDeck(
      cards,
      'Golden Connector Deck',
      { tags: ['connector-tag'] },
      String(OWNER),
      freeLocals
    );

    expect(result).toMatchObject({
      kind: 'held',
      code: 'held_for_plan',
      cardCount: 15,
      cards_held_back: 15,
      cards_delivered: 0,
    });
    expect(result).not.toHaveProperty('downloadUrl');
    expect(persisted).toEqual([]);
    expect(cardUsageCharges).toEqual([]);
    expect(heldDecks.rows).toHaveLength(1);
    expect(heldDecks.rows[0]).toMatchObject({
      card_count: 0,
      cards_held_back: 15,
      source: 'mcp',
      card_options: {
        deckName: 'Golden Connector Deck',
        'global-tags': 'connector-tag',
      },
    });

    bridgeDecks.length = 0;
    population = {
      ...signedInFree,
      locals: { owner: OWNER, patreon: false, subscriber: true },
    };
    const claimed = await new ClaimHeldDeckUseCase(
      heldDecks,
      new StorageHandler(),
      goldenService()
    ).execute({
      anonId: null,
      owner: String(OWNER),
      paying: true,
      requestId: 'golden-claim',
    });
    const deck = bridgeDecks[0];

    expect(claimed).toMatchObject({
      kind: 'plan',
      cardCount: 15,
      source: 'mcp',
    });
    expect(deck.name).toBe('Golden Connector Deck');
    expect(deck.cards[0].tags).toContain('connector-tag');
  }, 20_000);

  describe('for a deck with subdecks', () => {
    const subdeckCards = cards.map((card, index) => ({
      ...card,
      deck: index % 2 === 0 ? 'Alpha' : 'Beta',
    }));
    const subscriberLocals = { owner: OWNER, patreon: false, subscriber: true };

    function builtDecks() {
      return bridgeDecks.map((deck) => ({
        name: deck.name,
        cards: deck.cards.length,
      }));
    }

    async function claimAsSubscriber() {
      bridgeDecks.length = 0;
      population = { ...signedInFree, locals: subscriberLocals };
      return new ClaimHeldDeckUseCase(
        heldDecks,
        new StorageHandler(),
        goldenService()
      ).execute({
        anonId: null,
        owner: String(OWNER),
        paying: true,
        requestId: 'golden-claim',
      });
    }

    it('delivers the cards that fit, first subdeck first, and saves the rest for a plan', async () => {
      atCardsUsed(90);

      const result = await connector([], inMemoryUsers(90)).createDeck(
        subdeckCards,
        'Golden Connector Deck',
        undefined,
        String(OWNER),
        freeLocals
      );

      const heldUntil = heldDecks.rows[0].expires_at.toISOString().slice(0, 10);
      expect(result).toMatchObject({
        kind: 'deck',
        cardCount: 10,
        cards_held_back: 5,
        cards_delivered: 10,
        summary: 'Deck ready: Golden Connector Deck. 10 of 15 cards.',
        next_step: {
          plans_url: expect.stringMatching(
            new RegExp(
              `^https://2anki\\.net/pricing/\\?ref=mcp&k=partial&a=b&held_until=${heldUntil}#claim_uid=${OWNER}\\.\\d+\\.[\\w-]{22}$`
            )
          ),
          held_until: heldUntil,
        },
      });
      expect(builtDecks()).toEqual([
        { name: 'Golden Connector Deck::Alpha', cards: 8 },
        { name: 'Golden Connector Deck::Beta', cards: 2 },
      ]);
      expect(cardUsageCharges).toEqual([10]);
      expect(heldDecks.rows).toHaveLength(1);
      expect(heldDecks.rows[0]).toMatchObject({
        card_count: 10,
        cards_held_back: 5,
        source: 'mcp',
      });
    }, 20_000);

    it('gives the same held-cards message and link as a flat deck', async () => {
      atCardsUsed(90);
      const subdeck = await connector([], inMemoryUsers(90)).createDeck(
        subdeckCards,
        'Golden Connector Deck',
        undefined,
        String(OWNER),
        freeLocals
      );

      const flat = await connector([], inMemoryUsers(90)).createDeck(
        cards,
        'Golden Connector Deck',
        undefined,
        String(OWNER),
        freeLocals
      );

      const shown = (value: unknown) => {
        const { next_step, plan_notice, summary } = value as Record<
          string,
          unknown
        >;
        return { next_step, plan_notice, summary };
      };
      // claim_uid is `<owner>.<unix seconds>.<random>`, minted per response, so
      // two responses built a moment apart never share it. Mask it on both
      // sides and compare everything else exactly.
      const withoutClaimUid = (value: unknown) =>
        JSON.parse(
          JSON.stringify(value).replace(/claim_uid=[\w.-]+/g, 'claim_uid=<uid>')
        );
      expect(withoutClaimUid(shown(subdeck))).toEqual(
        withoutClaimUid(shown(flat))
      );
    }, 20_000);

    it('releases the whole deck with its subdecks once a plan is bought', async () => {
      atCardsUsed(90);
      await connector([], inMemoryUsers(90)).createDeck(
        subdeckCards,
        'Golden Connector Deck',
        undefined,
        String(OWNER),
        freeLocals
      );

      const claimed = await claimAsSubscriber();

      expect(claimed).toMatchObject({
        kind: 'plan',
        cardCount: 15,
        deckName: 'Golden Connector Deck.apkg',
        source: 'mcp',
      });
      expect(builtDecks()).toEqual([
        { name: 'Golden Connector Deck::Alpha', cards: 8 },
        { name: 'Golden Connector Deck::Beta', cards: 7 },
      ]);
      expect(bridgeDecks[1].cards.map((card) => card.name)).toEqual(
        subdeckCards
          .filter((card) => card.deck === 'Beta')
          .map((card) => expect.stringContaining(card.front))
      );
    }, 20_000);

    it('saves the whole deck for a plan when no free cards are left, and a plan releases it with its subdecks', async () => {
      atCardsUsed(100);
      const persisted: string[] = [];

      const result = await connector(persisted, inMemoryUsers(100)).createDeck(
        subdeckCards,
        'Golden Connector Deck',
        undefined,
        String(OWNER),
        freeLocals
      );

      expect(result).toMatchObject({
        kind: 'held',
        code: 'held_for_plan',
        cardCount: 15,
        cards_held_back: 15,
        cards_delivered: 0,
      });
      expect(persisted).toEqual([]);
      expect(cardUsageCharges).toEqual([]);
      expect(heldDecks.rows[0]).toMatchObject({
        card_count: 0,
        cards_held_back: 15,
        source: 'mcp',
      });

      const claimed = await claimAsSubscriber();

      expect(claimed).toMatchObject({ kind: 'plan', cardCount: 15 });
      expect(builtDecks()).toEqual([
        { name: 'Golden Connector Deck::Alpha', cards: 8 },
        { name: 'Golden Connector Deck::Beta', cards: 7 },
      ]);
    }, 20_000);

    it('lists a held subdeck deck as waiting, not as an empty account', async () => {
      atCardsUsed(100);
      const tools = connector([], inMemoryUsers(100));

      await tools.createDeck(
        subdeckCards,
        'Golden Connector Deck',
        undefined,
        String(OWNER),
        freeLocals
      );
      const result = await tools.listMyDecks(String(OWNER));

      expect(result).toEqual({
        listing: { decks: [], total: 0 },
        empty: false,
      });
    }, 20_000);

    it('never builds a website hold as a card list, even under the card list name', async () => {
      population = { ...signedInFree, locals: subscriberLocals };
      const named = subdeckCardListFile('Golden Connector Deck', subdeckCards);
      const file = {
        fieldname: 'file',
        originalname: named.originalname,
        encoding: '7bit',
        mimetype: 'application/octet-stream',
        size: named.size,
        buffer: named.buffer,
      } as unknown as Parameters<UploadService['convertHeldFileForOwner']>[1];

      const conversion = await goldenService()
        .convertHeldFileForOwner(
          String(OWNER),
          file,
          true,
          null,
          'golden-claim',
          null
        )
        .catch((error: unknown) => error);

      expect(conversion).toBeInstanceOf(EmptyDeckError);
      expect(builtDecks().some((deck) => deck.name.includes('::'))).toBe(false);
    }, 20_000);

    it('gives a paying caller the whole subdeck deck with no hold', async () => {
      atCardsUsed(100);

      const result = await connector([], inMemoryUsers(100)).createDeck(
        subdeckCards,
        'Golden Connector Deck',
        undefined,
        String(OWNER),
        subscriberLocals
      );

      expect(result).toMatchObject({ kind: 'deck', cardCount: 15 });
      expect(result).not.toHaveProperty('plan_notice');
      expect(builtDecks()).toEqual([
        { name: 'Golden Connector Deck::Alpha', cards: 8 },
        { name: 'Golden Connector Deck::Beta', cards: 7 },
      ]);
      expect(heldDecks.rows).toHaveLength(0);
    }, 20_000);
  });

  it('refuses as before when the deck cannot be saved', async () => {
    atCardsUsed(100);
    vi.spyOn(heldDecks, 'insert').mockRejectedValueOnce(
      new Error('connection reset')
    );

    const result = await connector().createDeck(
      cards,
      'Golden Connector Deck',
      undefined,
      String(OWNER),
      freeLocals
    );

    expect(result).toMatchObject({ kind: 'error', code: 'monthly_limit' });
    expect(heldDecks.rows).toHaveLength(0);
  }, 20_000);

  it('returns a photo converted by URL unchanged, with no plan lines', async () => {
    atCardsUsed(90);
    connectorFetch.body = ONE_PIXEL_PNG;
    const recorded: Record<string, unknown>[] = [];
    const server = buildMcpServer({
      owner: String(OWNER),
      locals: freeLocals,
      toolsService: connector(),
      recordToolCall: () => undefined,
      recordToolResult: (tool, success, code, extra) =>
        recorded.push({ tool, success, code, ...extra }),
    });
    const handler = (
      server as unknown as {
        _registeredTools: Record<
          string,
          {
            handler: (args: Record<string, unknown>) => Promise<{
              content: { text: string }[];
              structuredContent?: Record<string, unknown>;
            }>;
          }
        >;
      }
    )._registeredTools.convert_to_deck.handler;

    const result = await handler({ url: 'https://example.com/notes.png' });

    expect(result.structuredContent).toMatchObject({ kind: 'deck' });
    expect(result.structuredContent).not.toHaveProperty('cards_held_back');
    expect(result.structuredContent).not.toHaveProperty('plan_notice');
    expect(result.content[0].text).not.toContain('Plans on 2anki.net');
    expect(recorded).toEqual([
      {
        tool: 'convert_to_deck',
        success: true,
        code: undefined,
        inputSource: 'url',
        inputFormat: 'other',
        returned_as_error: false,
      },
    ]);
    expect(recorded[0]).not.toHaveProperty('held_for_plan');
    expect(heldDecks.rows).toHaveLength(0);
  }, 20_000);

  it('converts a UTF-16 card list fetched by link into the deck of its UTF-8 copy', async () => {
    const convertByLink = async (body: Buffer) => {
      await resetGoldenRun();
      atCardsUsed(0);
      connectorFetch.body = body;
      const server = buildMcpServer({
        owner: String(OWNER),
        locals: freeLocals,
        toolsService: connector(),
        recordToolCall: () => undefined,
        recordToolResult: () => undefined,
      });
      const handler = (
        server as unknown as {
          _registeredTools: Record<
            string,
            {
              handler: (args: Record<string, unknown>) => Promise<{
                content: { text: string }[];
                structuredContent?: Record<string, unknown>;
              }>;
            }
          >;
        }
      )._registeredTools.convert_to_deck.handler;
      await handler({ url: 'https://example.com/Golden%20Unicode.csv' });
      return bridgeDecks.map((deck) => ({
        ...deck,
        id: 'random per build',
        cards: deck.cards.map((card) =>
          'mod' in card ? { ...card, mod: 'second of the build' } : card
        ),
      }));
    };

    const fromUtf8 = await convertByLink(UPLOADS.unicodeList.body);
    const fromUtf16 = await convertByLink(UPLOADS.unicodeListUtf16.body);

    expect(fromUtf8[0].cards.length).toBeGreaterThan(0);
    expect(fromUtf16).toEqual(fromUtf8);
  }, 40_000);

  it('records a text file fetched by link that makes no cards as one connector empty-deck failure', async () => {
    atCardsUsed(0);
    connectorFetch.body = Buffer.from(UPLOADS.colonList.body);
    const server = buildMcpServer({
      owner: String(OWNER),
      locals: freeLocals,
      toolsService: connector(),
      recordToolCall: () => undefined,
      recordToolResult: () => undefined,
    });
    const handler = (
      server as unknown as {
        _registeredTools: Record<
          string,
          { handler: (args: Record<string, unknown>) => Promise<unknown> }
        >;
      }
    )._registeredTools.convert_to_deck.handler;

    await handler({ url: 'https://example.com/Golden%20Colon.txt' });

    expect(
      recordedEvents.filter((event) => event.name === 'conversion_failed')
    ).toEqual([
      {
        name: 'conversion_failed',
        props: expect.objectContaining({
          reason: 'empty_deck',
          entry: 'mcp',
          input_format: 'txt',
          text_line_shape: 'colon',
        }),
      },
    ]);
  }, 20_000);

  it('builds a term-line text file fetched by link into a deck', async () => {
    atCardsUsed(0);
    connectorFetch.body = Buffer.from(UPLOADS.termList.body);
    const server = buildMcpServer({
      owner: String(OWNER),
      locals: freeLocals,
      toolsService: connector(),
      recordToolCall: () => undefined,
      recordToolResult: () => undefined,
    });
    const handler = (
      server as unknown as {
        _registeredTools: Record<
          string,
          { handler: (args: Record<string, unknown>) => Promise<unknown> }
        >;
      }
    )._registeredTools.convert_to_deck.handler;

    await handler({ url: 'https://example.com/Golden%20Terms.txt' });

    expect(
      bridgeDecks.map((deck) => deck.cards.map((card) => card.name))
    ).toEqual([['Osmosis', 'Diffusion', 'Active transport']]);
    expect(
      recordedEvents.filter((event) => event.name === 'conversion_failed')
    ).toEqual([]);
  }, 20_000);

  it('builds term-line text sent with a .txt filename into a deck', async () => {
    atCardsUsed(0);
    const server = buildMcpServer({
      owner: String(OWNER),
      locals: freeLocals,
      toolsService: connector(),
      recordToolCall: () => undefined,
      recordToolResult: () => undefined,
    });
    const handler = (
      server as unknown as {
        _registeredTools: Record<
          string,
          { handler: (args: Record<string, unknown>) => Promise<unknown> }
        >;
      }
    )._registeredTools.convert_to_deck.handler;

    await handler({
      text: UPLOADS.termList.body,
      filename: 'Golden Terms.txt',
    });

    expect(
      bridgeDecks.map((deck) => deck.cards.map((card) => card.name))
    ).toEqual([['Osmosis', 'Diffusion', 'Active transport']]);
    expect(
      recordedEvents.filter((event) => event.name === 'conversion_failed')
    ).toEqual([]);
  }, 20_000);

  it('keeps a signed-in Drive deck cut at the limit marked as not from the connector', async () => {
    const result = await driveImport('large', {
      ...signedInFree,
      cardsUsed: 90,
    });

    expect(result.headers).toMatchObject({ 'x-held-for-plan': '1' });
    expect(result.headers).not.toHaveProperty('x-held-until');
    expect(heldDecks.rows).toHaveLength(1);
    expect(heldDecks.rows[0].source).toBeNull();
  }, 20_000);

  it('gives a paying caller the whole deck with no plan lines', async () => {
    population = {
      ...signedInFree,
      locals: { owner: OWNER, patreon: false, subscriber: true },
      cardsUsed: 100,
    };
    __setFeatureFlagDependencies({ repository: inMemoryFlags({}) });

    const result = await connector().createDeck(
      cards,
      'Golden Connector Deck',
      undefined,
      String(OWNER),
      { owner: OWNER, patreon: false, subscriber: true }
    );

    expect(result).toMatchObject({ kind: 'deck', cardCount: 15 });
    expect(result).not.toHaveProperty('cards_held_back');
    expect(result).not.toHaveProperty('plan_notice');
    expect(heldDecks.rows).toHaveLength(0);
  }, 20_000);

  type ConnectorToolResult = {
    content: { text: string }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };

  function connectorTool(
    locals: Record<string, unknown>,
    tool: string,
    recorded: Record<string, unknown>[]
  ): (args: Record<string, unknown>) => Promise<ConnectorToolResult> {
    const server = buildMcpServer({
      owner: String(OWNER),
      locals,
      toolsService: connector(),
      recordToolCall: () => undefined,
      recordToolResult: (name, success, code, extra) =>
        recorded.push({ tool: name, success, code, ...extra }),
    });
    return (
      server as unknown as {
        _registeredTools: Record<
          string,
          {
            handler: (
              args: Record<string, unknown>
            ) => Promise<ConnectorToolResult>;
          }
        >;
      }
    )._registeredTools[tool].handler;
  }

  it.each([
    ['subscriber', { owner: OWNER, patreon: false, subscriber: true }],
    [
      'pass holder',
      { owner: OWNER, patreon: false, subscriber: true, passKind: '24h' },
    ],
    ['lifetime account', { owner: OWNER, patreon: true, subscriber: false }],
  ])(
    'gives a %s past the free allowance the whole deck through the connector',
    async (_label, locals) => {
      population = { ...signedInFree, locals, cardsUsed: 100 };
      __setFeatureFlagDependencies({ repository: inMemoryFlags({}) });
      const recorded: Record<string, unknown>[] = [];

      const result = await connectorTool(
        locals,
        'create_deck',
        recorded
      )({ cards, deckName: 'Golden Connector Deck' });

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toMatchObject({
        kind: 'deck',
        cardCount: 15,
      });
      expect(result.structuredContent).not.toHaveProperty('status');
      expect(result.structuredContent).not.toHaveProperty('reason');
      expect(result.structuredContent).not.toHaveProperty('cards_held_back');
      expect(recorded).toEqual([
        {
          tool: 'create_deck',
          success: true,
          code: undefined,
          subdeckCount: 1,
          returned_as_error: false,
        },
      ]);
      expect(heldDecks.rows).toHaveLength(0);
    },
    20_000
  );

  it('answers a photo by URL at the free photo limit as the ordinary photo-limit result', async () => {
    population = { ...signedInFree, photosUsedThisMonth: 5 };
    __setFeatureFlagDependencies({ repository: inMemoryFlags({}) });
    connectorFetch.body = ONE_PIXEL_PNG;
    const claudeCallsBefore = claudeCalls.count;
    const recorded: Record<string, unknown>[] = [];

    const result = await connectorTool(
      freeLocals,
      'convert_to_deck',
      recorded
    )({ url: 'https://example.com/notes.png' });

    const message = result.content[0].text;
    expect(message).toMatch(
      /^You've used all 5 free photos for this month\. The count resets on [A-Z][a-z]+ \d{1,2}\. Plan details: https:\/\/2anki\.net\/pricing\/\?ref=mcp&k=photo&a=b#claim_uid=\d+\.\d+\.[\w-]{22}$/
    );
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({
      code: 'monthly_photo_limit',
      message,
      status: 'not_created',
      reason: 'monthly_photo_limit',
    });
    expect(recorded).toEqual([
      {
        tool: 'convert_to_deck',
        success: false,
        code: 'monthly_photo_limit',
        inputSource: 'url',
        inputFormat: 'other',
        returned_as_error: false,
      },
    ]);
    expect(claudeCalls.count).toBe(claudeCallsBefore);
  }, 20_000);

  it.each([
    ['Google Drive', driveImport],
    ['Dropbox', dropboxImport],
  ])(
    'saves nothing and adds no header for a %s import with no free cards left',
    async (_label, importFile) => {
      const result = await importFile('large', {
        ...signedInFree,
        cardsUsed: 100,
      });

      expect(result.status).toBe(302);
      expect(result.headers).not.toHaveProperty('x-cards-over-limit');
      expect(heldDecks.rows).toHaveLength(0);
    },
    20_000
  );

  it('saves nothing and adds no header for a web upload with no free cards left', async () => {
    const result = await upload('large', { ...signedInFree, cardsUsed: 100 });

    expect(result.status).toBe(302);
    expect(result.headers).toEqual({
      location:
        '/limit?kind=card_count&used=100&limit=100&reset_on=<next-month>',
    });
    expect(heldDecks.rows).toHaveLength(0);
  }, 20_000);

  it.each([
    ['a text upload', 'large' as const, { 'x-cards-over-limit': '120' }],
    ['a ZIP', 'zipWithImage' as const, {}],
  ])(
    'tells the connector how many cards went over the limit for %s',
    async (_label, file, extraHeaders) => {
      const result = await upload(file, {
        ...signedInFree,
        cardsUsed: 100,
        locals: { ...signedInFree.locals, mcp_auth: true },
      });

      expect(result.headers).toEqual({
        location:
          '/limit?kind=card_count&used=100&limit=100&reset_on=<next-month>',
        ...extraHeaders,
      });
      expect(heldDecks.rows).toHaveLength(0);
    },
    20_000
  );
});

describe('a card list saved as UTF-16 behind a byte order mark', () => {
  async function asUtf8ThenUtf16(
    convert: (file: 'unicodeList' | 'unicodeListUtf16') => Promise<unknown>
  ) {
    const outcome = async (file: 'unicodeList' | 'unicodeListUtf16') => ({
      result: await convert(file),
      decks: bridgeDecks.map((deck) => ({
        ...deck,
        id: 'random per build',
        cards: deck.cards.map((card) =>
          'mod' in card ? { ...card, mod: 'second of the build' } : card
        ),
      })),
      claudePrompts: [...claudeCalls.prompts],
    });
    const utf8 = await outcome('unicodeList');
    await resetGoldenRun();
    const utf16 = await outcome('unicodeListUtf16');
    return { utf8, utf16 };
  }

  it.each([
    ...[...cases, ...aiCases].map(([label, , who]) => [label, who] as const),
    [
      'a signed-in free upload from the native app',
      { ...signedInFree, fields: { source: 'app' } },
    ] as const,
  ])(
    'gets %s what its UTF-8 copy gets',
    async (_label, who) => {
      const { utf8, utf16 } = await asUtf8ThenUtf16((file) =>
        upload(file, who)
      );

      expect(utf8.decks.length + utf8.claudePrompts.length).toBeGreaterThan(0);
      expect(utf16).toEqual(utf8);
    },
    40_000
  );

  it.each([
    ['signed-in free', signedInFree],
    ['signed-out', signedOut],
  ])(
    'gets a %s Google Drive import what its UTF-8 copy gets',
    async (_label, who) => {
      const { utf8, utf16 } = await asUtf8ThenUtf16((file) =>
        driveImport(file, who)
      );

      expect(utf8.decks.length).toBeGreaterThan(0);
      expect(utf16).toEqual(utf8);
    },
    40_000
  );

  it.each([
    ['signed-in free', signedInFree],
    ['signed-out', signedOut],
  ])(
    'gets a %s Dropbox import what its UTF-8 copy gets',
    async (_label, who) => {
      const { utf8, utf16 } = await asUtf8ThenUtf16((file) =>
        dropboxImport(file, who)
      );

      expect(utf8.decks.length).toBeGreaterThan(0);
      expect(utf16).toEqual(utf8);
    },
    40_000
  );

  it('resumes a Day Pass AI preview of it as of its UTF-8 copy', async () => {
    const { utf8, utf16 } = await asUtf8ThenUtf16((file) =>
      previewThenResume({ ...resumeCases[0][1], previewed: file })
    );

    expect(utf8.decks[0].cards).toHaveLength(LARGE_DECK_CARDS);
    expect(utf16).toEqual(utf8);
  }, 40_000);

  it('builds the held deck its UTF-8 copy builds when a signed-out visitor claims it with a pass', async () => {
    const { utf8, utf16 } = await asUtf8ThenUtf16(async (file) => {
      const held = await goldenService().convertHeldFileForPass(
        LOCALS_PASS_ID,
        {
          originalname: UPLOADS[file].filename,
          buffer: UPLOADS[file].body,
          size: UPLOADS[file].body.byteLength,
        } as UploadedFile,
        {},
        'golden-pass-claim'
      );
      return { cardCount: held.cardCount, deckName: held.deckName };
    });

    expect(utf8.decks[0].cards).toHaveLength(LARGE_DECK_CARDS);
    expect(utf16).toEqual(utf8);
  }, 40_000);

  it.each([
    ['flag off', signedOut, 'golden-anon', false],
    [
      'pass-first test on, control arm',
      { ...signedOut, flags: { [LIMIT_WALL_PASS_FIRST_FLAG]: true } },
      'golden-anon',
      true,
    ],
    [
      'pass-first test on, pass-first arm',
      signedOutPassFirstArm,
      PASS_FIRST_ANON,
      true,
    ],
  ] as const)(
    'releases the cards its UTF-8 copy releases when a free owner signs up to claim it, %s',
    async (_label, visitor, anonId, passFirstLive) => {
      const { utf8, utf16 } = await asUtf8ThenUtf16(async (file) => {
        await upload(file, visitor);
        bridgeDecks.length = 0;
        population = signedInFree;
        const claimed = await new ClaimHeldDeckUseCase(
          heldDecks,
          new StorageHandler(),
          goldenService(),
          () => Promise.resolve(passFirstLive)
        ).execute({
          anonId,
          owner: String(OWNER),
          paying: false,
          requestId: 'golden-signup-claim',
        });
        return { ...claimed, downloadKey: 'keyed by the second of the claim' };
      });

      expect(utf8.decks[0].cards.length).toBeGreaterThan(0);
      expect(utf16).toEqual(utf8);
    },
    40_000
  );

  it('builds the held deck its UTF-8 copy builds when the owner claims it after paying', async () => {
    const { utf8, utf16 } = await asUtf8ThenUtf16(async (file) => {
      await upload(file, { ...signedInFree, cardsUsed: 90 });
      bridgeDecks.length = 0;
      population = {
        ...signedInFree,
        locals: { owner: OWNER, patreon: false, subscriber: true },
      };
      const claimed = await new ClaimHeldDeckUseCase(
        heldDecks,
        new StorageHandler(),
        goldenService()
      ).execute({
        anonId: null,
        owner: String(OWNER),
        paying: true,
        requestId: 'golden-claim',
      });
      return { ...claimed, downloadKey: 'keyed by the second of the claim' };
    });

    expect(utf8.decks[0].cards).toHaveLength(LARGE_DECK_CARDS);
    expect(utf16).toEqual(utf8);
  }, 40_000);
});

describe('a text upload the parser makes no cards from', () => {
  const payingAccount: Population = {
    ...signedInFree,
    locals: { owner: OWNER, patreon: false, subscriber: true },
  };

  function failures() {
    return recordedEvents.filter((event) => event.name === 'conversion_failed');
  }

  it.each([
    ['signed-out', signedOut],
    ['signed-out with no anon id yet', { ...signedOut, cookies: {} }],
    ['signed-out, pass-first arm', signedOutPassFirstArm],
    ['signed-in free', signedInFree],
    ['signed-in free with no cards left', { ...signedInFree, cardsUsed: 100 }],
    ['paying', payingAccount],
    ['the native app', { ...signedInFree, fields: { source: 'app' } }],
    [
      'signed-out with AI on when no sample came back',
      { ...signedOut, fields: AI_ON, previewReply: '[]' },
    ],
  ] as [string, Population][])(
    'records one empty-deck failure with the line shape for %s',
    async (_label, who) => {
      const result = await upload('colonList', who);

      expect(result.body).toMatchObject({ code: 'empty_export' });
      expect(failures()).toEqual([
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
    },
    20_000
  );

  it('records the prose shape of a paragraph', async () => {
    await upload('prose', signedOut);

    expect(failures()).toEqual([
      {
        name: 'conversion_failed',
        props: expect.objectContaining({
          reason: 'empty_deck',
          text_line_shape: 'prose',
          text_line_count_bucket: '1',
        }),
      },
    ]);
  }, 20_000);

  it('records a Markdown file it makes no cards from without a line shape', async () => {
    const result = await upload('proseMarkdown', signedOut);

    expect(result.body).toMatchObject({ code: 'markdown_likely_lossy' });
    expect(failures()).toEqual([
      {
        name: 'conversion_failed',
        props: expect.objectContaining({
          reason: 'empty_deck',
          input_format: 'md',
        }),
      },
    ]);
    expect(failures()[0].props).not.toHaveProperty('text_line_shape');
  }, 20_000);

  it('records the line shape of a Google Drive import', async () => {
    const result = await driveImport('colonList', signedOut);

    expect(result.body).toMatchObject({ code: 'empty_export' });
    expect(failures()).toEqual([
      {
        name: 'conversion_failed',
        props: expect.objectContaining({
          reason: 'empty_deck',
          input_format: 'txt',
          text_line_shape: 'colon',
        }),
      },
    ]);
  }, 20_000);

  it('records the line shape of a Dropbox import', async () => {
    const result = await dropboxImport('colonList', signedOut);

    expect(result.body).toMatchObject({ code: 'empty_export' });
    expect(failures()).toEqual([
      {
        name: 'conversion_failed',
        props: expect.objectContaining({
          reason: 'empty_deck',
          input_format: 'txt',
          text_line_shape: 'colon',
        }),
      },
    ]);
  }, 20_000);
});

describe('a text upload of term and definition lines', () => {
  const payingAccount: Population = {
    ...signedInFree,
    locals: { owner: OWNER, patreon: false, subscriber: true },
  };

  function failures() {
    return recordedEvents.filter((event) => event.name === 'conversion_failed');
  }

  it.each([
    ['signed-out', signedOut],
    ['signed-out with no anon id yet', { ...signedOut, cookies: {} }],
    ['signed-out, pass-first arm', signedOutPassFirstArm],
    ['signed-in free', signedInFree],
    ['paying', payingAccount],
    ['the native app', { ...signedInFree, fields: { source: 'app' } }],
  ] as [string, Population][])(
    'downloads a three-card deck for %s',
    async (_label, who) => {
      const result = await upload('termList', who);

      expect(result).toMatchObject({
        status: 200,
        body: { apkg: 'golden-apkg cards=3' },
        headers: { 'x-card-count': '3' },
      });
      expect(failures()).toEqual([]);
    },
    20_000
  );

  it('sends a signed-in free user with no cards left to the monthly limit page', async () => {
    const result = await upload('termList', {
      ...signedInFree,
      cardsUsed: 100,
    });

    expect(result).toMatchObject({
      status: 302,
      headers: {
        location:
          '/limit?kind=card_count&used=100&limit=100&reset_on=<next-month>',
      },
      cardsCharged: [],
    });
    expect(failures()).toEqual([
      {
        name: 'conversion_failed',
        props: expect.objectContaining({
          reason: 'monthly_limit',
          input_format: 'txt',
        }),
      },
    ]);
  }, 20_000);

  it('downloads the line deck for signed-out with AI on when no sample came back', async () => {
    const result = await upload('termList', {
      ...signedOut,
      fields: AI_ON,
      previewReply: '[]',
    });

    expect(result).toMatchObject({
      status: 200,
      body: { apkg: 'golden-apkg cards=3' },
      headers: { 'x-ai-preview-unavailable': '1', 'x-card-count': '3' },
    });
    expect(failures()).toEqual([]);
  }, 20_000);

  it.each([
    ['Google Drive', driveImport],
    ['Dropbox', dropboxImport],
  ])(
    'downloads the deck from a %s import',
    async (_label, importFile) => {
      const result = await importFile('termList', signedOut);

      expect(result).toMatchObject({
        status: 200,
        body: { apkg: 'golden-apkg cards=3' },
      });
      expect(failures()).toEqual([]);
    },
    20_000
  );
});
