import {
  readSubdeckCardList,
  SUBDECK_CARD_LIST_FILENAME,
  subdeckCardListFile,
} from './subdeckCardList';

const cards = [
  { front: 'ichi', back: '1', deck: 'Vocabulary' },
  { front: 'taberu', back: 'to eat', deck: 'Grammar' },
  { front: 'intro', back: 'welcome' },
];

function fileOf(originalname: string, body: unknown) {
  return {
    originalname,
    buffer: Buffer.from(
      typeof body === 'string' ? body : JSON.stringify(body),
      'utf-8'
    ),
  };
}

describe('subdeckCardListFile', () => {
  it('reads back the title and every card with its deck', () => {
    const file = subdeckCardListFile('JLPT N5', cards);

    expect(file.originalname).toBe(SUBDECK_CARD_LIST_FILENAME);
    expect(file.size).toBe(file.buffer.byteLength);
    expect(readSubdeckCardList(file)).toEqual({ title: 'JLPT N5', cards });
  });
});

describe('readSubdeckCardList', () => {
  const valid = { version: 1, title: 'JLPT N5', cards };

  it('ignores any file with another name', () => {
    expect(readSubdeckCardList(fileOf('notes.json', valid))).toBeNull();
  });

  it.each([
    ['text that is not JSON', '{not json'],
    ['another version', { ...valid, version: 2 }],
    ['an empty title', { ...valid, title: ' ' }],
    ['no cards', { ...valid, cards: [] }],
    ['a card with no front', { ...valid, cards: [{ front: ' ', back: 'b' }] }],
    ['a card whose back is not text', { ...valid, cards: [{ front: 'a' }] }],
    [
      'a card whose deck is not text',
      { ...valid, cards: [{ front: 'a', back: 'b', deck: 3 }] },
    ],
    [
      'more cards than create_deck takes',
      {
        ...valid,
        cards: Array.from({ length: 501 }, () => ({ front: 'a', back: 'b' })),
      },
    ],
  ])('refuses %s', (_label, body) => {
    expect(
      readSubdeckCardList(fileOf(SUBDECK_CARD_LIST_FILENAME, body))
    ).toBeNull();
  });

  it('keeps only front, back and deck from each card', () => {
    const read = readSubdeckCardList(
      fileOf(SUBDECK_CARD_LIST_FILENAME, {
        ...valid,
        cards: [{ front: 'a', back: 'b', deck: 'D', extra: 'x' }],
      })
    );

    expect(read).toEqual({
      title: 'JLPT N5',
      cards: [{ front: 'a', back: 'b', deck: 'D' }],
    });
  });
});
