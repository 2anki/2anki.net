import { vi } from 'vitest';
import BlockHandler from './BlockHandler';
import CardOption from '../../../lib/parser/Settings/CardOption';
import CustomExporter from '../../../lib/parser/exporters/CustomExporter';
import ParserRules from '../../../lib/parser/ParserRules';
import Workspace from '../../../lib/parser/WorkSpace';
import NotionAPIWrapper from '../NotionAPIWrapper';
import { setupTests } from '../../../test/configure-jest';

beforeEach(() => setupTests());

function richText(content: string, bold = false, code = false) {
  return {
    type: 'text' as const,
    text: { content, link: null },
    annotations: {
      bold,
      italic: false,
      strikethrough: false,
      underline: false,
      code,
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

function makeApi(childrenById: Record<string, unknown[]>): NotionAPIWrapper {
  return {
    getPage: vi.fn().mockResolvedValue({
      id: 'page-1',
      object: 'page',
      created_time: '',
      last_edited_time: '',
    }),
    getPageTitle: vi.fn().mockResolvedValue('Sums'),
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

async function onlyCard(
  title: ReturnType<typeof richText>[],
  back: ReturnType<typeof richText>[],
  options: Record<string, string>
) {
  const handler = new BlockHandler(
    new CustomExporter('', new Workspace(true, 'fs').location),
    makeApi({
      'page-1': [block('toggle-1', 'toggle', title, true)],
      'toggle-1': [block('para-1', 'paragraph', back)],
    }),
    new CardOption({ cherry: 'false', ...options })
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
  return cards[0];
}

describe('typed-answer cards on the Notion connection, as the card types docs describe them', () => {
  it.each(['true', 'false'])(
    'types the bold word in the toggle title with Cloze Deletion %s',
    async (cloze) => {
      const card = await onlyCard(
        [richText('What is 21 + 21 = '), richText('42', true)],
        [richText('Basic arithmetic')],
        { 'enable-input': 'true', cloze }
      );

      expect(card).toMatchObject({ enableInput: true, answer: '42' });
      expect(card.name).not.toContain('42');
    }
  );

  it('keeps bold text on the back as a basic card with Cloze Deletion on', async () => {
    const card = await onlyCard(
      [richText('What is 21 + 21?')],
      [richText('42', true)],
      { 'enable-input': 'true', cloze: 'true' }
    );

    expect(card.enableInput).toBe(false);
    expect(card.back).toContain('42');
  });

  it('does not type a short back on its own with Cloze Deletion off', async () => {
    const card = await onlyCard(
      [richText('What is 21 + 21?')],
      [richText('42')],
      { 'enable-input': 'true', cloze: 'false' }
    );

    expect(card.enableInput).toBe(false);
    expect(card.back).toContain('42');
  });

  it.each(['true', 'false'])(
    'lets the typed answer win when the title has both code and bold text, Cloze Deletion %s',
    async (cloze) => {
      const card = await onlyCard(
        [
          richText('Ribosomes', false, true),
          richText(' build '),
          richText('proteins', true),
        ],
        [richText('From amino acids')],
        { 'enable-input': 'true', cloze }
      );

      expect(card).toMatchObject({
        enableInput: true,
        cloze: false,
        answer: 'proteins',
      });
      expect(card.name).toContain('Ribosomes');
      expect(card.name).not.toContain('{{c1::');
    }
  );
});
