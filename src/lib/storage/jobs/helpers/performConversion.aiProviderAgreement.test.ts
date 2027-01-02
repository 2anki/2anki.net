import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Knex } from 'knex';
import { vi, type Mock } from 'vitest';

const { mockStreamFn, mockCreateFn } = vi.hoisted(() => ({
  mockStreamFn: vi.fn(),
  mockCreateFn: vi.fn(),
}));

vi.mock('@anthropic-ai/sdk', async () => {
  const actual =
    await vi.importActual<typeof import('@anthropic-ai/sdk')>(
      '@anthropic-ai/sdk'
    );
  return {
    ...actual,
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { messages: { stream: mockStreamFn, create: mockCreateFn } };
    }),
  };
});

const mailer = vi.hoisted(() => ({
  sendConversionEmail: vi.fn().mockResolvedValue(undefined),
  sendConversionLinkEmail: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../../services/EmailService/EmailService', async () => {
  const actual = await vi.importActual<
    typeof import('../../../../services/EmailService/EmailService')
  >('../../../../services/EmailService/EmailService');
  return { ...actual, getDefaultEmailService: () => mailer };
});
vi.mock('../../StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {};
  }),
}));
vi.mock('../../../../usecases/jobs/BuildDeckForJobUseCase');
vi.mock('../../../../services/events/track', () => ({ track: vi.fn() }));

import performConversion from './performConversion';
import type NotionAPIWrapper from '../../../../services/NotionService/NotionAPIWrapper';
import { BuildDeckForJobUseCase } from '../../../../usecases/jobs/BuildDeckForJobUseCase';
import { AI_PROVIDER_CONSENT_REQUIRED_MESSAGE } from '../../../claude/providers/AiProviderConsentRequiredError';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../../featureFlags/getFeatureFlag';
import {
  readAiProviderChoicesFromMemory,
  storedAccountEmails,
  storedAiProviderChoices,
} from '../../../../test/fakes/aiProviderChoices';
import {
  fakeProviderCalls,
  onlyBuiltProviders,
  restoreBuiltProviders,
} from '../../../../test/fakes/builtCardModelProviders';
import {
  OWNER,
  createJobCompletionDatabase,
  insertJob,
  jobStatus,
} from '../../../../test/fakes/jobCompletionDatabase';

const PAGE_ID = 'notion-page-id';
const TIME = '2026-12-01T00:00:00.000Z';

function richText(content: string) {
  return [
    {
      type: 'text',
      text: { content, link: null },
      plain_text: content,
      href: null,
      annotations: {
        bold: false,
        italic: false,
        strikethrough: false,
        underline: false,
        code: false,
        color: 'default',
      },
    },
  ];
}

function block(id: string, type: string, text: string, hasChildren: boolean) {
  return {
    object: 'block',
    id,
    type,
    has_children: hasChildren,
    created_time: TIME,
    last_edited_time: TIME,
    archived: false,
    in_trash: false,
    parent: { type: 'page_id', page_id: PAGE_ID },
    [type]: { rich_text: richText(text), color: 'default' },
  };
}

const children: Record<string, unknown[]> = {
  notionpageid: [block('t1', 'toggle', 'What does a leaf make?', true)],
  [PAGE_ID]: [block('t1', 'toggle', 'What does a leaf make?', true)],
  t1: [block('b1', 'bulleted_list_item', 'Sugar', false)],
};

function notionApi(): NotionAPIWrapper {
  return {
    forbiddenBlockCount: 0,
    getPage: vi.fn(async () => ({
      id: PAGE_ID,
      object: 'page',
      created_time: TIME,
      last_edited_time: TIME,
      url: 'https://notion.so/notion-page-id',
      properties: {},
    })),
    getPageTitle: vi.fn(async () => 'Biology'),
    getTopLevelTags: vi.fn(async () => []),
    getBlocks: vi.fn(async ({ id }: { id: string }) => ({
      results: children[id] ?? [],
      has_more: false,
    })),
  } as unknown as NotionAPIWrapper;
}

async function saveAiOnForPage(database: Knex): Promise<void> {
  await database.schema.createTable('settings', (t) => {
    t.increments('id');
    t.string('owner');
    t.string('object_id');
    t.text('payload');
  });
  await database('settings').insert({
    owner: OWNER,
    object_id: PAGE_ID,
    payload: JSON.stringify({ 'claude-ai-flashcards': 'true' }),
  });
}

function deckBuilt(): Mock {
  const execute = vi.fn().mockResolvedValue({
    size: 1,
    key: 'deck-key',
    apkg: Buffer.from('apkg'),
  });
  (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
    return { execute };
  });
  return execute;
}

async function failureReason(database: Knex): Promise<string | null> {
  const row = await database('jobs')
    .where({ object_id: PAGE_ID, owner: OWNER })
    .first('job_reason_failure');
  return row?.job_reason_failure ?? null;
}

describe('a Notion page conversion for an account on another AI company that has not agreed', () => {
  const otherCompanies = ['openai', 'gemini', 'mistral'];
  let database: Knex;
  let workspaceBase: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation(() => undefined);
    }
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'notion-agreement-'));
    vi.stubEnv('WORKSPACE_BASE', workspaceBase);
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test');
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini');
    vi.stubEnv('MISTRAL_API_KEY', 'test-mistral');
    onlyBuiltProviders('anthropic', 'openai', 'gemini', 'mistral');
    readAiProviderChoicesFromMemory();
    storedAccountEmails.set(Number(OWNER), 'learner@example.invalid');
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: () => Promise.resolve(null),
        set: () => Promise.resolve(null),
      },
    });
    mockStreamFn.mockReset();
    mockCreateFn.mockReset();
    database = await createJobCompletionDatabase();
    await saveAiOnForPage(database);
    await insertJob(database, PAGE_ID, 'started');
  });

  afterEach(async () => {
    restoreBuiltProviders();
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await database.destroy();
    fs.rmSync(workspaceBase, { recursive: true, force: true });
  });

  it.each(otherCompanies)(
    'builds the deck from the Notion blocks and is not refused for agreement when the account is on %s',
    async (stored) => {
      storedAiProviderChoices.set(Number(OWNER), stored);
      const buildDeck = deckBuilt();

      await expect(
        performConversion(database, {
          title: 'A Notion page',
          api: notionApi(),
          id: PAGE_ID,
          owner: OWNER,
          isPaying: true,
          type: 'page',
          jobDbId: 1,
        })
      ).resolves.toBeUndefined();

      expect(await jobStatus(database, PAGE_ID)).toBe('done');
      expect(await failureReason(database)).not.toBe(
        AI_PROVIDER_CONSENT_REQUIRED_MESSAGE
      );
      expect(buildDeck).toHaveBeenCalledTimes(1);
      const [{ decks, settings }] = buildDeck.mock.calls[0];
      expect(settings.claudeAIFlashcards).toBe(true);
      expect(decks.flatMap((deck: { cards: unknown[] }) => deck.cards)).toEqual(
        [
          expect.objectContaining({
            name: expect.stringContaining('What does a leaf make?'),
            back: expect.stringContaining('Sugar'),
          }),
        ]
      );
      expect(fakeProviderCalls).toEqual([]);
      expect(mockStreamFn).not.toHaveBeenCalled();
      expect(mockCreateFn).not.toHaveBeenCalled();
    }
  );
});
