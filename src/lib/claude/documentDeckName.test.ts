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

  it('cuts an oversized h1 at the last word boundary within 120 characters', () => {
    const name = deriveDocumentDeckName(
      `<h1>${'word '.repeat(6_000)}</h1>`,
      undefined
    );

    expect(name).toBe(Array.from({ length: 24 }, () => 'word').join(' '));
    expect(name!.length).toBeLessThanOrEqual(120);
  });

  it('cuts an unclosed h1 that swallows the document body', () => {
    const name = deriveDocumentDeckName(
      `<body><h1>Photosynthesis<p>${'Light reactions happen in the thylakoid. '.repeat(1_000)}</p></body>`,
      undefined
    );

    expect(name!.length).toBeLessThanOrEqual(120);
    expect(name!.startsWith('Photosynthesis')).toBe(true);
    expect(name!.endsWith(' ')).toBe(false);
  });

  it('cuts a single word longer than 120 characters at 120', () => {
    expect(
      deriveDocumentDeckName(`<h1>${'x'.repeat(30_000)}</h1>`, undefined)
    ).toBe('x'.repeat(120));
  });

  it('collapses line breaks, tabs and control characters to single spaces', () => {
    expect(
      deriveDocumentDeckName(
        '<h1>Cell\n\nbiology\r\n\tand\u0007 \u001bgenetics\u007f</h1>',
        undefined
      )
    ).toBe('Cell biology and genetics');
  });

  it('keeps a :: in the h1 from adding a sub-deck level', () => {
    expect(
      deriveDocumentDeckName('<h1>Biology::Cells :: Mitosis</h1>', undefined)
    ).toBe('Biology: Cells: Mitosis');
  });

  it('does not end a cut name on a colon', () => {
    const name = deriveDocumentDeckName(
      `<h1>${'a'.repeat(115)} b:: ${'c'.repeat(200)}</h1>`,
      undefined
    );

    expect(name).toBe(`${'a'.repeat(115)} b`);
  });

  it('cleans a file-name fallback the same way', () => {
    expect(
      deriveDocumentDeckName('<p>text</p>', `A::B\n${'y'.repeat(300)}.html`)
    ).toBe('A: B');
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
