import { buildUserContentBlocks, type DeckInfo } from './ClaudeService';
import {
  buildDocumentDeckInstruction,
  deckNameFromFileName,
  deriveDocumentDeckName,
  rootUnderDocumentDeck,
} from './documentDeckName';

function deck(name: string): DeckInfo {
  return { name, image: '', style: null, id: 1, settings: {}, cards: [] };
}

describe('deriveDocumentDeckName', () => {
  it('prefers the first h1 over the title and the file name', () => {
    expect(
      deriveDocumentDeckName(
        '<html><head><title>Title</title></head><body><h1> First\n heading </h1><h1>Second</h1></body></html>',
        'file.html'
      )
    ).toBe('First heading');
  });

  it('uses the title when there is no h1', () => {
    expect(
      deriveDocumentDeckName(
        '<html><head><title>Title</title></head><body><h2>Not this</h2></body></html>',
        'file.html'
      )
    ).toBe('Title');
  });

  it('skips a blank h1', () => {
    expect(
      deriveDocumentDeckName(
        '<html><head><title>Title</title></head><body><h1>  </h1></body></html>',
        undefined
      )
    ).toBe('Title');
  });

  it('is undefined when nothing names the document', () => {
    expect(deriveDocumentDeckName('<p>text</p>', undefined)).toBeUndefined();
  });
});

describe('deckNameFromFileName', () => {
  it.each([
    ['Page 0123456789abcdef0123456789abcdef.html', 'Page'],
    ['folder\\sub/Notes.md', 'Notes'],
    ['slides.pptx.html', 'slides'],
    ['plain.txt', 'plain'],
    ['.html', ''],
  ])('%s becomes %s', (fileName, expected) => {
    expect(deckNameFromFileName(fileName)).toBe(expected);
  });
});

describe('rootUnderDocumentDeck', () => {
  it('moves top-level decks under the document deck and keeps its sub-decks', () => {
    const rooted = rootUnderDocumentDeck(
      [
        deck('Doc'),
        deck('Doc::Part'),
        deck('Other'),
        deck('Other::Part'),
        deck('Other::Part::Deeper'),
        deck('Docs'),
      ],
      'Doc'
    );

    expect(rooted.map((d) => d.name)).toEqual([
      'Doc',
      'Doc::Part',
      'Doc',
      'Doc::Part',
      'Doc::Part::Deeper',
      'Doc',
    ]);
  });

  it('keeps a document name that itself holds a sub-deck separator', () => {
    const rooted = rootUnderDocumentDeck(
      [deck('A::B::C'), deck('X::C')],
      'A::B'
    );

    expect(rooted.map((d) => d.name)).toEqual(['A::B::C', 'A::B::C']);
  });

  it('gives a moved deck the id of its new name and leaves the others alone', () => {
    const [kept, moved, alreadyThere] = rootUnderDocumentDeck(
      [deck('Doc'), deck('Other'), deck('Doc')],
      'Doc'
    );

    expect(kept.id).toBe(1);
    expect(moved.id).not.toBe(1);
    expect(alreadyThere.id).toBe(1);
  });

  it('returns the decks as they are without a document name', () => {
    const decks = [deck('One'), deck('Two')];
    expect(rootUnderDocumentDeck(decks, undefined)).toBe(decks);
  });
});

describe('buildUserContentBlocks — document deck name', () => {
  it('sends the deck name in the uncached trailing block, after the media list', () => {
    const blocks = buildUserContentBlocks(
      '<p>content</p>',
      ['image.png'],
      undefined,
      '',
      undefined,
      undefined,
      'Doc "quoted"'
    );

    expect(blocks).toHaveLength(2);
    expect(blocks[0].text).not.toContain('Put every card in the deck');
    expect(blocks[1]).toEqual({
      type: 'text',
      text: `\n\n${buildDocumentDeckInstruction('Doc "quoted"')}`,
    });
    expect(blocks[1].text).toContain(
      'Put every card in the deck "Doc \\"quoted\\""'
    );
  });
});
