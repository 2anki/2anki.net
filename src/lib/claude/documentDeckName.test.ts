import { vi } from 'vitest';
import * as cheerio from 'cheerio';
import * as XLSX from 'xlsx';
import { convertXLSXToHTML } from '../../infrastracture/adapters/fileConversion/convertXLSXToHTML';
import { combineSlidesIntoHTML } from '../pdf/combineSlidesIntoHTML';
import type { SlideUnit } from '../parser/sourceUnits/extractPptxSourceUnits';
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

describe('chooseDocumentDeckName — joiners that spell words', () => {
  const ZWNJ = String.fromCodePoint(0x200c);
  const ZWJ = String.fromCodePoint(0x200d);
  const PERSIAN_LESSONS = `${String.fromCodePoint(0x62f, 0x631, 0x633)}${ZWNJ}${String.fromCodePoint(0x647, 0x627)}`;
  const SINHALA_SRI = `${String.fromCodePoint(0xdc1, 0xdca)}${ZWJ}${String.fromCodePoint(0xdbb, 0xdd3)}`;

  it.each([
    ['Persian plural', PERSIAN_LESSONS],
    ['Sinhala conjunct', SINHALA_SRI],
  ])('keeps the joiner inside a %s', (_script, word) => {
    expect(deriveDocumentDeckName(`<h1>${word}</h1>`, undefined)).toBe(word);
  });

  it('gives no name to a heading made only of joiners', () => {
    expect(
      deriveDocumentDeckName(`<h1>${ZWNJ}${ZWJ} ${ZWJ}</h1>`, undefined)
    ).toBeUndefined();
  });

  it.each([
    ['between two colons', `Cells:${ZWJ}:${ZWNJ} Mitosis`, 'Cells: Mitosis'],
    ['before a colon', `Cells${ZWJ}: Mitosis`, 'Cells: Mitosis'],
    ['before a colon run', `Cells${ZWNJ} :: Mitosis`, 'Cells: Mitosis'],
    ['after a leading colon', `: ${ZWJ}Cells`, 'Cells'],
    ['at both ends', `${ZWJ}Cells${ZWNJ}`, 'Cells'],
    ['beside a space', `Cells ${ZWJ} Mitosis`, 'Cells Mitosis'],
  ])('drops a joiner %s', (_where, heading, expected) => {
    expect(deriveDocumentDeckName(`<h1>${heading}</h1>`, undefined)).toBe(
      expected
    );
  });

  it('leaves no joiner at the end of a name cut at the cap', () => {
    const cutInsideAWord = `${'x'.repeat(117)}ab${ZWNJ}cd`;

    expect(
      deriveDocumentDeckName(`<h1>${cutInsideAWord}</h1>`, undefined)
    ).toBe(`${'x'.repeat(117)}ab`);
  });

  it('cleans at most 512 characters of a file name of 60,000 joiners', () => {
    const replace = vi.spyOn(String.prototype, 'replace');

    const name = deriveDocumentDeckName(
      '<p>no title</p>',
      `${ZWNJ.repeat(60_000)}x.html`
    );
    const joinerPassLengths = replace.mock.calls
      .map(([, replacement], call) =>
        typeof replacement === 'function'
          ? String(replace.mock.contexts[call]).length
          : 0
      )
      .filter((length) => length > 0);
    replace.mockRestore();

    expect(name).toBeUndefined();
    expect(Math.max(...joinerPassLengths)).toBeLessThanOrEqual(512);
  });
});

describe('chooseDocumentDeckName — joiner before a space or colon', () => {
  const ZWNJ = String.fromCodePoint(0x200c);
  const ZWJ = String.fromCodePoint(0x200d);
  const FULLWIDTH_COLON = String.fromCodePoint(0xff1a);
  const DEVANAGARI_KA = String.fromCodePoint(0x915);
  const DEVANAGARI_VIRAMA = String.fromCodePoint(0x94d);
  const MALAYALAM_NA = String.fromCodePoint(0xd28);
  const MALAYALAM_KA = String.fromCodePoint(0xd15);
  const MALAYALAM_VIRAMA = String.fromCodePoint(0xd4d);
  const SYNTHETIC_MALAYALAM_N_VIRAMA_WORD = `${String.fromCodePoint(0xd05, 0xd35)}${MALAYALAM_NA}${MALAYALAM_VIRAMA}${ZWJ}`;
  const MALAYALAM_NEXT = String.fromCodePoint(0xd2a, 0xd3e, 0xd20, 0xd02);
  const SYNTHETIC_BENGALI_TA_VIRAMA_WORD = `${String.fromCodePoint(0x9b9, 0x99f, 0x9be, 0x9a4, 0x9cd)}${ZWJ}`;
  const BENGALI_NEXT = String.fromCodePoint(0x9aa, 0x9be, 0x9a0);
  const BENGALI_TA = String.fromCodePoint(0x9a4);
  const BENGALI_VIRAMA = String.fromCodePoint(0x9cd);

  it.each([
    [
      'legacy Malayalam chillu',
      SYNTHETIC_MALAYALAM_N_VIRAMA_WORD,
      MALAYALAM_NEXT,
    ],
    [
      'legacy Bengali khanda ta',
      SYNTHETIC_BENGALI_TA_VIRAMA_WORD,
      BENGALI_NEXT,
    ],
  ])(
    'keeps the joiner that ends a %s before a space',
    (_script, word, next) => {
      expect(
        deriveDocumentDeckName(`<h1>${word} ${next}</h1>`, undefined)
      ).toBe(`${word} ${next}`);
    }
  );

  it.each([
    ['legacy Malayalam chillu', SYNTHETIC_MALAYALAM_N_VIRAMA_WORD],
    ['legacy Bengali khanda ta', SYNTHETIC_BENGALI_TA_VIRAMA_WORD],
  ])('keeps the joiner that ends a %s at the end of the name', (_s, word) => {
    expect(deriveDocumentDeckName(`<h1>${word}</h1>`, undefined)).toBe(word);
  });

  it.each([
    ['a Latin letter', `Cells${ZWJ} Mitosis`, 'Cells Mitosis'],
    ['a Malayalam letter', `${MALAYALAM_NA}${ZWJ} x`, `${MALAYALAM_NA} x`],
    [
      'a virama and a ZWNJ',
      `${MALAYALAM_NA}${MALAYALAM_VIRAMA}${ZWNJ} x`,
      `${MALAYALAM_NA}${MALAYALAM_VIRAMA} x`,
    ],
    [
      'a virama and a ZWNJ then a ZWJ',
      `${MALAYALAM_NA}${MALAYALAM_VIRAMA}${ZWNJ}${ZWJ} x`,
      `${MALAYALAM_NA}${MALAYALAM_VIRAMA} x`,
    ],
    [
      'a Bengali virama and a ZWNJ',
      `${BENGALI_TA}${BENGALI_VIRAMA}${ZWNJ} x`,
      `${BENGALI_TA}${BENGALI_VIRAMA} x`,
    ],
    [
      'a Devanagari virama',
      `${DEVANAGARI_KA}${DEVANAGARI_VIRAMA}${ZWJ} x`,
      `${DEVANAGARI_KA}${DEVANAGARI_VIRAMA} x`,
    ],
    ['a space', `x ${ZWJ} ${MALAYALAM_NEXT}`, `x ${MALAYALAM_NEXT}`],
    [
      'a virama and a leading space',
      `${MALAYALAM_VIRAMA} ${ZWJ}x`,
      `${MALAYALAM_VIRAMA} x`,
    ],
  ])(
    'still drops a joiner after %s before a space',
    (_after, heading, expected) => {
      expect(deriveDocumentDeckName(`<h1>${heading}</h1>`, undefined)).toBe(
        expected
      );
    }
  );

  it.each([
    [
      'a Malayalam consonant the standard does not list',
      `${MALAYALAM_KA}${MALAYALAM_VIRAMA}${ZWJ} x`,
    ],
    ['a virama with no consonant before it', `${MALAYALAM_VIRAMA}${ZWJ} x`],
    [
      'a Bengali virama with no consonant before it',
      `${BENGALI_VIRAMA}${ZWJ} x`,
    ],
  ])('keeps a joiner after %s', (_after, heading) => {
    expect(deriveDocumentDeckName(`<h1>${heading}</h1>`, undefined)).toBe(
      heading
    );
  });

  it('keeps a non-joiner that follows the joiner of a legacy chillu', () => {
    const heading = `${SYNTHETIC_MALAYALAM_N_VIRAMA_WORD}${ZWNJ} x`;

    expect(deriveDocumentDeckName(`<h1>${heading}</h1>`, undefined)).toBe(
      heading
    );
  });

  it.each([
    ['legacy Malayalam chillu', SYNTHETIC_MALAYALAM_N_VIRAMA_WORD],
    ['legacy Bengali khanda ta', SYNTHETIC_BENGALI_TA_VIRAMA_WORD],
  ])('keeps the joiner that ends a %s before a colon', (_script, word) => {
    expect(deriveDocumentDeckName(`<h1>${word}: x</h1>`, undefined)).toBe(
      `${word}: x`
    );
  });

  it('keeps the joiner that ends a legacy chillu when it is the 120th code point', () => {
    const heading = `${'x'.repeat(115)}${SYNTHETIC_MALAYALAM_N_VIRAMA_WORD}${'y'.repeat(10)}`;

    expect(deriveDocumentDeckName(`<h1>${heading}</h1>`, undefined)).toBe(
      `${'x'.repeat(115)}${SYNTHETIC_MALAYALAM_N_VIRAMA_WORD}`
    );
  });

  it('cuts a legacy chillu between its virama and joiner when the joiner is the 121st code point', () => {
    const heading = `${'x'.repeat(116)}${SYNTHETIC_MALAYALAM_N_VIRAMA_WORD}${'y'.repeat(10)}`;

    expect(deriveDocumentDeckName(`<h1>${heading}</h1>`, undefined)).toBe(
      `${'x'.repeat(116)}${SYNTHETIC_MALAYALAM_N_VIRAMA_WORD.slice(0, -1)}`
    );
  });

  it('keeps the joiner that ends a legacy chillu when the name is cut at the cap', () => {
    const heading = `${'x'.repeat(100)}${SYNTHETIC_MALAYALAM_N_VIRAMA_WORD} ${'y'.repeat(30)}`;

    expect(deriveDocumentDeckName(`<h1>${heading}</h1>`, undefined)).toBe(
      `${'x'.repeat(100)}${SYNTHETIC_MALAYALAM_N_VIRAMA_WORD}`
    );
  });

  it.each([
    [
      'before a fullwidth colon',
      `Cells${ZWJ}${FULLWIDTH_COLON}Mitosis`,
      `Cells${FULLWIDTH_COLON}Mitosis`,
    ],
    [
      'after a fullwidth colon',
      `Cells${FULLWIDTH_COLON}${ZWJ}Mitosis`,
      `Cells${FULLWIDTH_COLON}Mitosis`,
    ],
    [
      'between two fullwidth colons',
      `Cells${FULLWIDTH_COLON}${ZWNJ}${FULLWIDTH_COLON}Mitosis`,
      'Cells: Mitosis',
    ],
    [
      'before a run of fullwidth colons',
      `Cells${ZWJ}${FULLWIDTH_COLON}${FULLWIDTH_COLON}Mitosis`,
      'Cells: Mitosis',
    ],
  ])('drops a joiner %s', (_where, heading, expected) => {
    expect(deriveDocumentDeckName(`<h1>${heading}</h1>`, undefined)).toBe(
      expected
    );
  });

  it('keeps a joiner inside a word that sits beside a fullwidth colon', () => {
    const word = `${String.fromCodePoint(0x62f, 0x631, 0x633)}${ZWNJ}${String.fromCodePoint(0x647, 0x627)}`;

    expect(
      deriveDocumentDeckName(
        `<h1>${word}${FULLWIDTH_COLON}${word}</h1>`,
        undefined
      )
    ).toBe(`${word}${FULLWIDTH_COLON}${word}`);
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

describe('chooseDocumentDeckName — names no one chose', () => {
  it.each([
    'deck.md',
    'deck.html',
    'Untitled.html',
    'Untitled document.docx.html',
    'Untitled-3.md',
    'upload.txt',
    'index.html',
    'Default.pdf',
    'document.md',
    'file.html',
    'page.html',
  ])('does not name a document after the placeholder file name %j', (name) => {
    expect(
      deriveDocumentDeckName('<p>Some pasted text</p>', name)
    ).toBeUndefined();
  });

  it('still names a document after a real file name', () => {
    expect(
      deriveDocumentDeckName('<p>Some pasted text</p>', 'deck of cells.md')
    ).toBe('deck of cells');
  });
});

describe('chooseDocumentDeckName — titles converters write from the file name', () => {
  function workbook(): Buffer {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ['Front', 'Back'],
        ['Mitosis', 'Cell division'],
      ]),
      'Sheet1'
    );
    return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
  }

  function slide(id: string, title: string): SlideUnit {
    return {
      id,
      visibleText: title,
      speakerNotes: '',
      role: 'title',
      title,
      paragraphs: ['An answer'],
      chromeParagraphs: [],
      textWithChrome: [],
      hasPicture: false,
    };
  }

  it.each(['grades.xlsx', 'Export/grades.xlsx'])(
    'drops the extension and folder from a spreadsheet title %j',
    (title) => {
      const html = convertXLSXToHTML(workbook(), title);

      expect(deriveDocumentDeckName(html, undefined)).toBe('grades');
    }
  );

  it.each(['slides.pdf', 'slides.pptx', 'Export/slides.pptx'])(
    'drops the extension from a slide deck title %j',
    (title) => {
      const html = combineSlidesIntoHTML(
        [slide('1', 'First'), slide('2', 'Second')],
        [],
        title
      );

      expect(deriveDocumentDeckName(html, undefined)).toBe('slides');
    }
  );

  const DEEP_FOLDERS =
    'Biology 101 - Autumn semester 2026/Week 07 - Cellular respiration and photosynthesis/Practice material for the exam';

  it('drops the folders from a spreadsheet title longer than the name cap', () => {
    const html = convertXLSXToHTML(workbook(), `${DEEP_FOLDERS}/grades.xlsx`);

    expect(
      chooseDocumentDeckName(readDocumentTitles(cheerio.load(html)), undefined)
    ).toEqual({ name: 'grades', fromFileName: true });
  });

  it('drops the folders from a slide deck title longer than the name cap', () => {
    const html = combineSlidesIntoHTML(
      [slide('1', 'First'), slide('2', 'Second')],
      [],
      `${DEEP_FOLDERS}/slides.pptx`
    );

    expect(
      chooseDocumentDeckName(readDocumentTitles(cheerio.load(html)), undefined)
    ).toEqual({ name: 'slides', fromFileName: true });
  });

  it('reads a file name title with whitespace around it as the file name', () => {
    expect(
      chooseDocumentDeckName(
        readDocumentTitles(
          cheerio.load('<title>\n Export/grades.xlsx \n</title>')
        ),
        undefined
      )
    ).toEqual({ name: 'grades', fromFileName: true });
  });

  it('keeps a title that only looks like it has an extension', () => {
    expect(
      deriveDocumentDeckName('<title>Version 2.0 notes</title>', undefined)
    ).toBe('Version 2.0 notes');
  });
});

describe('buildDocumentDeckInstruction', () => {
  it('is one labelled line naming the deck and how sub-decks start', () => {
    expect(buildDocumentDeckInstruction('Photosynthesis::Light')).toBe(
      'Deck: put every card in the deck "Photosynthesis::Light"; a sub-deck name must start with "Photosynthesis::Light::".'
    );
  });
});

describe('chooseDocumentDeckName — titles that are the file name', () => {
  it('marks a PDF text title that repeats the file name as file-derived', () => {
    expect(
      chooseDocumentDeckName(
        readDocumentTitles(cheerio.load('<title>lecture</title><p>x</p>')),
        'lecture.pdf.html'
      )
    ).toEqual({ name: 'lecture', fromFileName: true });
  });

  it('marks a title with a source extension as file-derived', () => {
    expect(
      chooseDocumentDeckName(
        readDocumentTitles(cheerio.load('<title>grades.xlsx</title>')),
        undefined
      )
    ).toEqual({ name: 'grades', fromFileName: true });
  });

  it('keeps a real title as content beside an unrelated file name', () => {
    expect(
      chooseDocumentDeckName(
        readDocumentTitles(cheerio.load('<title>Cell biology</title>')),
        'lecture.pdf.html'
      )
    ).toEqual({ name: 'Cell biology', fromFileName: false });
  });

  it('skips a placeholder file name written as the title', () => {
    expect(
      chooseDocumentDeckName(
        readDocumentTitles(cheerio.load('<title>Default.pdf</title>')),
        undefined
      )
    ).toBeUndefined();
  });

  it('collapses C1 control characters like other control characters', () => {
    expect(
      deriveDocumentDeckName('<h1>Cell\u0090biology\u009F</h1>', undefined)
    ).toBe('Cell biology');
  });
});

describe('rootUnderDocumentDeck — model answers that spell the root', () => {
  it('roots an answer that is the raw h1 as the document deck', () => {
    expect(
      rootUnderDocumentDeck([deck('Biology::Cells')], 'Biology: Cells').map(
        (d) => d.name
      )
    ).toEqual(['Biology: Cells']);
  });

  it('puts an answer that is the raw h1 under its section', () => {
    expect(
      rootUnderDocumentDeck(
        [deck('Biology::Cells')],
        'Biology: Cells',
        'Mitosis'
      ).map((d) => d.name)
    ).toEqual(['Biology: Cells::Mitosis']);
  });

  it('keeps the document name when every answer spells the raw h1', () => {
    const rooting = createDocumentDeckRooting();
    const first = rooting.root(
      [deck('Biology::Cells::Mitosis')],
      'Biology: Cells'
    );
    const second = rooting.root(
      [deck('Biology::Cells::Meiosis')],
      'Biology: Cells'
    );

    expect(rooting.finish([...first, ...second]).map((d) => d.name)).toEqual([
      'Biology: Cells::Mitosis',
      'Biology: Cells::Meiosis',
    ]);
  });

  it('keeps a section sub-topic under its own section', () => {
    const rooting = createDocumentDeckRooting();
    const first = rooting.root(
      [deck('Chapter 1::Enzymes')],
      'Doc',
      'Chapter 1'
    );
    const second = rooting.root(
      [deck('Chapter 2::Enzymes')],
      'Doc',
      'Chapter 2'
    );

    expect(rooting.finish([...first, ...second]).map((d) => d.name)).toEqual([
      'Doc::Chapter 1::Enzymes',
      'Doc::Chapter 2::Enzymes',
    ]);
  });

  it('keeps two sections whose headings hold :: apart', () => {
    const rooting = createDocumentDeckRooting();
    const first = rooting.root(
      [deck('std::vector')],
      'C++ Notes',
      'std::vector'
    );
    const second = rooting.root(
      [deck('boost::vector')],
      'C++ Notes',
      'boost::vector'
    );

    expect(rooting.finish([...first, ...second]).map((d) => d.name)).toEqual([
      'C++ Notes::std: vector',
      'C++ Notes::boost: vector',
    ]);
  });

  it('does not rename the document after sections whose headings share a :: prefix', () => {
    const rooting = createDocumentDeckRooting();
    const first = rooting.root(
      [deck('std::vector')],
      'C++ Notes',
      'std::vector'
    );
    const second = rooting.root([deck('std::map')], 'C++ Notes', 'std::map');

    expect(rooting.finish([...first, ...second]).map((d) => d.name)).toEqual([
      'C++ Notes::std: vector',
      'C++ Notes::std: map',
    ]);
  });

  it('keeps a sub-topic under a section whose heading holds ::', () => {
    expect(
      rootUnderDocumentDeck(
        [deck('std::vector::Methods')],
        'C++ Notes',
        'std::vector'
      ).map((d) => d.name)
    ).toEqual(['C++ Notes::std: vector::Methods']);
  });

  it('does not rename the document after a section every answer started with', () => {
    const rooting = createDocumentDeckRooting();
    const first = rooting.root(
      [deck('Chapter 1::Enzymes')],
      'Doc',
      'Chapter 1'
    );
    const second = rooting.root(
      [deck('Chapter 1::Lipids')],
      'Doc',
      'Chapter 1'
    );

    expect(rooting.finish([...first, ...second]).map((d) => d.name)).toEqual([
      'Doc::Chapter 1::Enzymes',
      'Doc::Chapter 1::Lipids',
    ]);
  });
});

describe('rootUnderDocumentDeck — long model answers', () => {
  it('does bounded work on an answer of 20,000 parts', () => {
    const answer = Array.from({ length: 20_000 }, () => 'a').join('::');
    const replace = vi.spyOn(String.prototype, 'replace');

    const [rooted] = rootUnderDocumentDeck([deck(answer)], 'Doc');
    const calls = replace.mock.calls.length;
    replace.mockRestore();

    expect(calls).toBeLessThan(500);
    expect(rooted.name.startsWith('Doc::a::a')).toBe(true);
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

  it.each([
    '\u061C',
    '\u2061',
    '\u2064',
    '\uFE0F',
    '\u034F',
    '\u3164',
    '\u{E0001}',
    '\u{E0062}',
  ])('strips the format or ignorable character %j', (character) => {
    expect(
      deriveDocumentDeckName(`<h1>Cell${character}biology</h1>`, undefined)
    ).toBe('Cellbiology');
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
    expect(blocks[0].text).not.toContain('Deck: put every card in the deck');
    expect(blocks[1]).toEqual({
      type: 'text',
      text: `\n\n${buildDocumentDeckInstruction('Doc "quoted"')}`,
    });
    expect(blocks[1].text).toContain(
      'Deck: put every card in the deck "Doc \\"quoted\\""'
    );
  });
});
