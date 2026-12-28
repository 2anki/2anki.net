import { vi } from 'vitest';
import BlockHandler from './BlockHandler';
import CardOption from '../../../lib/parser/Settings/CardOption';
import CustomExporter from '../../../lib/parser/exporters/CustomExporter';
import { HtmlNestedTooDeeplyError } from '../../../lib/parser/htmlTooLargeToParse';
import ParserRules from '../../../lib/parser/ParserRules';
import Workspace from '../../../lib/parser/WorkSpace';
import NotionAPIWrapper from '../NotionAPIWrapper';
import { setupTests } from '../../../test/configure-jest';

beforeEach(() => {
  setupTests();
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});

afterEach(() => vi.restoreAllMocks());

function toggle(index: number, levels: number) {
  const isDeepest = index === levels;
  const title = `Toggle ${index}`;
  return {
    object: 'block',
    id: `toggle-${index}`,
    parent: { type: 'page_id', page_id: 'page-1' },
    created_time: '',
    last_edited_time: '',
    created_by: { object: 'user', id: 'u' },
    last_edited_by: { object: 'user', id: 'u' },
    has_children: !isDeepest,
    archived: false,
    in_trash: false,
    type: 'toggle',
    toggle: {
      rich_text: [
        {
          type: 'text' as const,
          text: { content: title, link: null },
          annotations: {
            bold: false,
            italic: false,
            strikethrough: false,
            underline: false,
            code: isDeepest,
            color: 'default' as const,
          },
          plain_text: title,
          href: null,
        },
      ],
      color: 'default',
    },
  };
}

function notionApi(levels: number): NotionAPIWrapper {
  return {
    getPage: vi.fn().mockResolvedValue({
      id: 'page-1',
      object: 'page',
      created_time: '',
      last_edited_time: '',
    }),
    getPageTitle: vi.fn().mockResolvedValue('Nested'),
    getTopLevelTags: vi.fn().mockResolvedValue([]),
    getBlocks: vi.fn().mockImplementation(({ id }: { id: string }) => {
      const next = id === 'page-1' ? 1 : Number(id.replace('toggle-', '')) + 1;
      return Promise.resolve({
        object: 'list',
        results: next <= levels ? [toggle(next, levels)] : [],
        next_cursor: null,
        has_more: false,
        type: 'block',
        block: {},
      });
    }),
  } as unknown as NotionAPIWrapper;
}

async function convert(levels: number, settings: Record<string, string>) {
  const handler = new BlockHandler(
    new CustomExporter('', new Workspace(true, 'fs').location),
    notionApi(levels),
    new CardOption(settings)
  );
  const decks = await handler.findFlashcards({
    parentType: 'page' as const,
    topLevelId: 'page-1',
    rules: new ParserRules(),
    decks: [],
    parentName: '',
  });
  return decks.flatMap((deck) => deck.cards);
}

describe('a Notion page of toggles inside each other', () => {
  const readers: [string, Record<string, string>][] = [
    [
      'cloze from toggle content',
      { cloze: 'true', 'cloze-from-toggle-content': 'true' },
    ],
    ['multiple choice', { 'mcq-enabled': 'true' }],
  ];

  it.each(readers)(
    'is refused past the nesting limit with %s on',
    async (_name, settings) => {
      await expect(convert(260, settings)).rejects.toThrow(
        HtmlNestedTooDeeplyError
      );
    }
  );

  it.each(readers)(
    'converts 150 levels of toggles with %s on',
    async (_name, settings) => {
      const cards = await convert(150, settings);

      expect(cards).toHaveLength(1);
      expect(`${cards[0].name}${cards[0].back}`).toContain('Toggle 150');
    }
  );
});
