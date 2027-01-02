import { vi } from 'vitest';

vi.mock('../../../data_layer', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

import type Anthropic from '@anthropic-ai/sdk';

import BlockHandler from './BlockHandler';
import CardOption from '../../../lib/parser/Settings/CardOption';
import CustomExporter from '../../../lib/parser/exporters/CustomExporter';
import ParserRules from '../../../lib/parser/ParserRules';
import Workspace from '../../../lib/parser/WorkSpace';
import NotionAPIWrapper from '../NotionAPIWrapper';
import { setupTests } from '../../../test/configure-jest';
import {
  readAiProviderChoicesFromMemory,
  storedAiProviderChoices,
} from '../../../test/fakes/aiProviderChoices';
import {
  createMistralEdge,
  MISTRAL_HOST,
  type MistralEdge,
} from '../../../test/fakes/mistralEdge';
import {
  resolveCardModelProvider,
  uploadAiSubjectOf,
} from '../../../lib/claude/providers/resolveCardModelProvider';
import { AGREED_AI_PROVIDER_FIELD } from '../../../lib/upload/agreedAiProvider';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../../lib/featureFlags/getFeatureFlag';

const USER = 73;
const TIME = '2026-01-01T00:00:00.000Z';
const unusedAnthropic = {} as Anthropic;

let mistral: MistralEdge;
const otherRequests: string[] = [];

function mistralFlagOn() {
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) =>
        Promise.resolve(key === 'ai_provider_mistral' ? true : null),
      set: () => Promise.resolve(null),
    },
  });
}

async function routedFetch(
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith(MISTRAL_HOST)) return mistral.fetch(url, init);
  otherRequests.push(url);
  return new Response('{}', { status: 500 });
}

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
    parent: { type: 'page_id', page_id: 'page-1' },
    [type]: { rich_text: richText(text), color: 'default' },
  };
}

const children: Record<string, unknown[]> = {
  'page-1': [block('t1', 'toggle', 'What does a leaf make?', true)],
  t1: [block('b1', 'bulleted_list_item', 'Sugar', false)],
};

const notionApi = {
  getPage: vi.fn(async () => ({
    id: 'page-1',
    object: 'page',
    created_time: TIME,
    last_edited_time: TIME,
    url: 'https://notion.so/page-1',
    properties: {},
  })),
  getPageTitle: vi.fn(async () => 'Biology'),
  getTopLevelTags: vi.fn(async () => []),
  getBlocks: vi.fn(async ({ id }: { id: string }) => ({
    results: children[id] ?? [],
    has_more: false,
  })),
} as unknown as NotionAPIWrapper;

function savedSettingsAgreeingTo(company: string): CardOption {
  return new CardOption({
    ...CardOption.LoadDefaultOptions(),
    'claude-ai-flashcards': 'true',
    [AGREED_AI_PROVIDER_FIELD]: company,
  });
}

function convertNotionPage(settings: CardOption) {
  const exporter = new CustomExporter('', new Workspace(true, 'fs').location);
  const bl = new BlockHandler(exporter, notionApi, settings);
  return bl.findFlashcards({
    parentType: 'page',
    topLevelId: 'page-1',
    rules: new ParserRules(),
    decks: [],
    parentName: '',
  });
}

describe('a Notion-connected conversion for an account on Mistral with AI cards saved on', () => {
  beforeEach(() => {
    setupTests();
    vi.stubGlobal('fetch', vi.fn(routedFetch));
    vi.stubEnv('MISTRAL_API_KEY', 'mistral-notion-test');
    mistralFlagOn();
    readAiProviderChoicesFromMemory();
    storedAiProviderChoices.set(USER, 'mistral');
    mistral = createMistralEdge();
    otherRequests.length = 0;
  });

  afterEach(() => {
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('would be routed to Mistral, so silence below is a real reading', async () => {
    const settings = savedSettingsAgreeingTo('mistral');

    const provider = await resolveCardModelProvider(
      uploadAiSubjectOf(USER, settings.agreedAiProvider),
      unusedAnthropic
    );

    expect(provider.id).toBe('mistral');
  });

  it.each(['mistral', 'anthropic'])(
    'builds its cards from the Notion blocks and sends nothing to Mistral when the settings agree to %s',
    async (company) => {
      const decks = await convertNotionPage(savedSettingsAgreeingTo(company));

      const cards = decks.flatMap((deck) => deck.cards);
      expect(cards).toHaveLength(1);
      expect(cards[0].name).toContain('What does a leaf make?');
      expect(cards[0].back).toContain('Sugar');
      expect(mistral.requests).toEqual([]);
      expect(otherRequests).toEqual([]);
    }
  );
});
