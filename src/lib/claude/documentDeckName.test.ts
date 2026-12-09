import * as cheerio from 'cheerio';
import { buildUserContentBlocks, type DeckInfo } from './ClaudeService';
import { deterministicId } from './deterministicId';
import {
  buildDocumentDeckInstruction,
  chooseDocumentDeckName,
  createDocumentDeckRooting,
  deckNameFromFileName,
  readDocumentTitles,
  rootUnderDocumentDeck,
} from './documentDeckName';

function deck(name: string): DeckInfo {
  return { name, image: '', style: null, id: 1, settings: {}, cards: [] };
}

function deriveDocumentDeckName(
  html: string,
  sourceFileName: string | undefined
): string | undefined {
  return chooseDocumentDeckName(
    readDocumentTitles(cheerio.load(html)),
    sourceFileName
  )?.name;
}

describe('chooseDocumentDeckName', () => {
  it('prefers a Notion page title over other h1s and the title', () => {
    expect(
      deriveDocumentDeckName(
        '<html><head><title>Title</title></head><body><h1>Chapter 1</h1><header><h1 class="page-title"> Page\n title </h1></header><h1>Chapter 2</h1></body></html>',
        'file.html'
      )
    ).toBe('Page title');
  });

  it('uses an h1 when it is the only one', () => {
    expect(
      deriveDocumentDeckName(
        '<html><head><title>Title</title></head><body><h1>Only heading</h1></body></html>',
        'file.html'
      )
    ).toBe('Only heading');
  });

  it('does not name the document after its first chapter when there are several h1s', () => {
    expect(
      deriveDocumentDeckName(
        '<html><head><title>Title</title></head><body><h1>Chapter 1</h1><h1>Chapter 2</h1></body></html>',
        'file.html'
      )
    ).toBe('Title');
  });

  it('falls to the file name when several h1s and no title name the document', () => {
    expect(
      deriveDocumentDeckName(
        '<body><h1>Chapter 1</h1><h1>Chapter 2</h1></body>',
        'Lecture notes.docx.html'
      )
    ).toBe('Lecture notes');
  });

  it('falls to the next name when a cut leaves a stub under three characters', () => {
    expect(
      deriveDocumentDeckName(
        `<html><head><title>Title</title></head><body><h1>a ${'x'.repeat(500)}</h1></body></html>`,
        undefined
      )
    ).toBe('Title');
  });

  it.each(['Key terms:', 'Chapter 3:', 'Biology::', ': Intro :'])(
    'strips colons at the edges of %j',
    (heading) => {
      const name = deriveDocumentDeckName(`<h1>${heading}</h1>`, undefined)!;

      expect(name).toBe(heading.replace(/^[\s:]+|[\s:]+$/g, ''));
      expect(buildDocumentDeckInstruction(name)).not.toContain(':::');
    }
  );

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

  const LONE_SURROGATE = /[\uD800-\uDFFF]/u;

  function expectWellFormed(name: string | undefined) {
    expect(name).toBeDefined();
    expect(LONE_SURROGATE.test(name!)).toBe(false);
    expect(() => encodeURIComponent(name!)).not.toThrow();
  }

  it('cuts by character, so an emoji at the cap is kept whole', () => {
    const name = deriveDocumentDeckName(
      `<h1>${'x'.repeat(119)}${'😀'.repeat(10)}</h1>`,
      undefined
    );

    expectWellFormed(name);
    expect(name).toBe(`${'x'.repeat(119)}😀`);
  });

  it.each([
    ['common CJK', '光合作用'.repeat(100)],
    ['supplementary CJK', '𠀀'.repeat(200)],
  ])(
    'cuts a long %s heading with no spaces at 120 characters',
    (_kind, heading) => {
      const name = deriveDocumentDeckName(`<h1>${heading}</h1>`, undefined);

      expectWellFormed(name);
      expect(Array.from(name!)).toHaveLength(120);
    }
  );

  it('drops a lone surrogate already in the heading', () => {
    const name = deriveDocumentDeckName('<h1>A\uD800B</h1>', undefined);

    expectWellFormed(name);
    expect(name).toBe('AB');
  });

  it.each([
    ['a: ::b', 'a: b'],
    ['Biology:', 'Biology'],
    ['Biology :: ', 'Biology'],
    ['a:\u200B:b', 'a: b'],
    ['a : : b', 'a: b'],
    ['a::::b:', 'a: b'],
    ['10:30 lecture', '10:30 lecture'],
  ])(
    'never leaves :: in, or a colon at the end of, the h1 %j',
    (heading, expected) => {
      const name = deriveDocumentDeckName(`<h1>${heading}</h1>`, undefined);

      expect(name).toBe(expected);
      expect(name!.includes('::')).toBe(false);
      expect(name!.endsWith(':')).toBe(false);
    }
  );

  it('skips an h1 that is only colons', () => {
    expect(
      deriveDocumentDeckName(
        '<head><title>Title</title></head><h1>:::</h1>',
        undefined
      )
    ).toBe('Title');
  });

  it('strips zero-width and bidirectional control characters', () => {
    expect(
      deriveDocumentDeckName(
        '<h1>\uFEFFCell\u200Bbio\u202Elogy\u2066\u2069 and\u0085genetics\u200F</h1>',
        undefined
      )
    ).toBe('Cellbiology and genetics');
  });

  it('cleans a file-name fallback the same way', () => {
    expect(
      deriveDocumentDeckName('<p>text</p>', `A::B\n${'y'.repeat(300)}.html`)
    ).toBe('A: B');
  });
});

describe('deckNameFromFileName', () => {
  it.each([
    ['photo.png.html', 'photo'],
    ['scan.JPEG.html', 'scan'],
    ['board.webp.html', 'board'],
    ['Page 0123456789abcdef0123456789abcdef.html', 'Page'],
    ['folder\\sub/Notes.md', 'Notes'],
    ['slides.pptx.html', 'slides'],
    ['plain.txt', 'plain'],
    ['.html', ''],
  ])('%s becomes %s', (fileName, expected) => {
    expect(deckNameFromFileName(fileName)).toBe(expected);
  });
});

describe('chooseDocumentDeckName — hostile input', () => {
  it('names a document whose title is millions of colons after its page title', () => {
    const html = `<html><head><title>${':'.repeat(4_000_000)}</title></head><body><h1 class="page-title">Good name</h1></body></html>`;

    expect(deriveDocumentDeckName(html, undefined)).toBe('Good name');
  });

  it('never hands the cleaner more than the start of a candidate', () => {
    const html = `<h1>${'x'.repeat(600)}${':'.repeat(4_000_000)}</h1>`;

    expect(deriveDocumentDeckName(html, undefined)).toBe('x'.repeat(120));
  });

  it('names a 5 MB unclosed h1 from its start', () => {
    const html = `<body><h1>Photosynthesis notes<p>${'light '.repeat(900_000)}</p></body>`;

    const name = deriveDocumentDeckName(html, undefined)!;

    expect(name.startsWith('Photosynthesis notes')).toBe(true);
    expect(Array.from(name).length).toBeLessThanOrEqual(120);
  });

  it('strips word joiners, soft hyphens and the Mongolian vowel separator', () => {
    expect(
      deriveDocumentDeckName(
        '<h1>Cell\u2060bio\u00ADlogy\u180E</h1>',
        undefined
      )
    ).toBe('Cellbiology');
  });

  it.each([
    ['Biology\uFF1A', 'Biology'],
    ['Biology\uFF1A\uFF1ACells', 'Biology: Cells'],
    ['Biology:\uFF1ACells', 'Biology: Cells'],
    ['\u6A19\u984C\uFF1A\u526F', '\u6A19\u984C\uFF1A\u526F'],
  ])('treats the fullwidth colon in %j like a colon', (heading, expected) => {
    expect(deriveDocumentDeckName(`<h1>${heading}</h1>`, undefined)).toBe(
      expected
    );
  });

  it('says whether the name came from the file name', () => {
    const titles = readDocumentTitles(cheerio.load('<p>text</p>'));

    expect(chooseDocumentDeckName(titles, 'notes.html')).toEqual({
      name: 'notes',
      fromFileName: true,
    });
    expect(
      chooseDocumentDeckName(
        readDocumentTitles(cheerio.load('<h1>Heading</h1>')),
        'notes.html'
      )
    ).toEqual({ name: 'Heading', fromFileName: false });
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

  it.each([
    ['Plants :: Light', 'Doc::Light'],
    [' Doc :: Part ', 'Doc::Part'],
    ['Other::', 'Doc'],
    ['Other:: ::Light', 'Doc::Light'],
    ['::', 'Doc'],
    ['Biology::Doc::Light', 'Doc::Light'],
    ['Biology::Doc', 'Doc'],
    ['Biology::doc::Light', 'Doc::Light'],
    ['DOC :: Part', 'Doc::Part'],
  ])('roots %j as %j', (name, expected) => {
    expect(rootUnderDocumentDeck([deck(name)], 'Doc')[0].name).toBe(expected);
  });

  it('puts a bare section deck under the root as that section', () => {
    const rooted = rootUnderDocumentDeck(
      [deck('First section'), deck('Doc'), deck('Other::Part')],
      'Doc',
      'First:: section\n'
    );

    expect(rooted.map((d) => d.name)).toEqual([
      'Doc::First: section',
      'Doc::First: section',
      'Doc::Part',
    ]);
  });

  it('gives a moved deck the id of its new name and leaves the others alone', () => {
    const [kept, moved, alreadyThere] = rootUnderDocumentDeck(
      [deck('Doc'), deck('Other::Part'), deck('Doc')],
      'Doc'
    );

    expect(kept.id).toBe(1);
    expect(moved.id).toBe(deterministicId('Doc::Part'));
    expect(alreadyThere.id).toBe(1);
  });

  it('returns the decks as they are without a document name', () => {
    const decks = [deck('One'), deck('Two')];
    expect(rootUnderDocumentDeck(decks, undefined)).toBe(decks);
  });
});

describe('createDocumentDeckRooting', () => {
  it('keeps the one top-level name every named answer chose', () => {
    const rooting = createDocumentDeckRooting();
    const first = rooting.root([deck('My deck')], 'Doc');
    const second = rooting.root([deck('My deck::Part')], 'Doc');

    const finished = rooting.finish([...first, ...second]);

    expect(finished.map((d) => d.name)).toEqual(['My deck', 'My deck::Part']);
    expect(finished[0].id).toBe(deterministicId('My deck'));
  });

  it('keeps the document name when the answers disagree', () => {
    const rooting = createDocumentDeckRooting();
    const first = rooting.root([deck('One')], 'Doc');
    const second = rooting.root([deck('Two::Part')], 'Doc');

    expect(rooting.finish([...first, ...second]).map((d) => d.name)).toEqual([
      'Doc',
      'Doc::Part',
    ]);
  });

  it.each(['Untitled deck', 'Deck Name'])(
    'does not keep the generic name %j even when every answer chose it',
    (generic) => {
      const rooting = createDocumentDeckRooting();
      const first = rooting.root([deck(generic)], 'Doc');
      const second = rooting.root([deck(`${generic}::Part`)], 'Doc');

      expect(rooting.finish([...first, ...second]).map((d) => d.name)).toEqual([
        'Doc',
        'Doc::Part',
      ]);
    }
  );

  it('does not count a bare answer to a section as a chosen name', () => {
    const rooting = createDocumentDeckRooting();
    const first = rooting.root([deck('Section A')], 'Doc', 'Section A');
    const second = rooting.root([deck('Section A')], 'Doc', 'Section A');

    expect(rooting.finish([...first, ...second]).map((d) => d.name)).toEqual([
      'Doc::Section A',
      'Doc::Section A',
    ]);
  });

  it('leaves answers to unnamed requests alone', () => {
    const rooting = createDocumentDeckRooting();
    const decks = [deck('One'), deck('Two')];

    expect(rooting.finish(rooting.root(decks, undefined))).toBe(decks);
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
