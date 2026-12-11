import { vi } from 'vitest';
import BlockHandler from './BlockHandler';
import CardOption from '../../../lib/parser/Settings/CardOption';
import CustomExporter from '../../../lib/parser/exporters/CustomExporter';
import ParserRules from '../../../lib/parser/ParserRules';
import Workspace from '../../../lib/parser/WorkSpace';
import NotionAPIWrapper from '../NotionAPIWrapper';
import { setupTests } from '../../../test/configure-jest';

beforeEach(() => setupTests());

function richText(content: string, annotation: 'bold' | 'code' | null = null) {
  return {
    type: 'text' as const,
    text: { content, link: null },
    annotations: {
      bold: annotation === 'bold',
      italic: false,
      strikethrough: false,
      underline: false,
      code: annotation === 'code',
      color: 'default' as const,
    },
    plain_text: content,
    href: null,
  };
}

function block(
  id: string,
  type: string,
  rich: ReturnType<typeof richText>[],
  hasChildren = false
) {
  return {
    object: 'block',
    id,
    parent: { type: 'page_id', page_id: 'page-1' },
    created_time: '',
    last_edited_time: '',
    created_by: { object: 'user', id: 'u' },
    last_edited_by: { object: 'user', id: 'u' },
    has_children: hasChildren,
    archived: false,
    in_trash: false,
    type,
    [type]: { rich_text: rich, color: 'default' },
  };
}

function notionApi(childrenById: Record<string, unknown[]>): NotionAPIWrapper {
  return {
    getPage: vi.fn().mockResolvedValue({
      id: 'page-1',
      object: 'page',
      created_time: '',
      last_edited_time: '',
    }),
    getPageTitle: vi.fn().mockResolvedValue('Cells'),
    getTopLevelTags: vi.fn().mockResolvedValue([]),
    getBlocks: vi.fn().mockImplementation(({ id }: { id: string }) =>
      Promise.resolve({
        object: 'list',
        results: childrenById[id] ?? [],
        next_cursor: null,
        has_more: false,
        type: 'block',
        block: {},
      })
    ),
  } as unknown as NotionAPIWrapper;
}

describe('a Notion toggle title with both code and bold text', () => {
  it('keeps the typed answer, with Cloze Deletion on', async () => {
    const handler = new BlockHandler(
      new CustomExporter('', new Workspace(true, 'fs').location),
      notionApi({
        'page-1': [
          block(
            'toggle-1',
            'toggle',
            [
              richText('Ribosomes', 'code'),
              richText(' build '),
              richText('proteins', 'bold'),
            ],
            true
          ),
        ],
        'toggle-1': [
          block('para-1', 'paragraph', [richText('From amino acids')]),
        ],
      }),
      new CardOption({ cherry: 'false', 'enable-input': 'true', cloze: 'true' })
    );

    const decks = await handler.findFlashcards({
      parentType: 'page' as const,
      topLevelId: 'page-1',
      rules: new ParserRules(),
      decks: [],
      parentName: '',
    });
    const cards = decks.flatMap((deck) => deck.cards);

    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      cloze: false,
      enableInput: true,
      answer: 'proteins',
    });
    expect(cards[0].name).not.toContain('{{c');
    expect(cards[0].name).not.toContain('{{type:');
  });
});
