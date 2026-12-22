import type { DeckInfo } from './ClaudeService';
import {
  createDocumentDeckRooting,
  createUnnamedDocumentRooting,
  rootUnderDocumentDeck,
  sectionDeckName,
} from './documentDeckName';

const ZWJ = String.fromCodePoint(0x200d);
const MALAYALAM_VIRAMA = String.fromCodePoint(0xd4d);
const MALAYALAM_KA = String.fromCodePoint(0xd15);
const SYNTHETIC_ENDING_WITH_JOINER = `${String.fromCodePoint(0xd05, 0xd35, 0xd28)}${MALAYALAM_VIRAMA}${ZWJ}`;
const SYNTHETIC_ENDING_WITHOUT_JOINER = SYNTHETIC_ENDING_WITH_JOINER.slice(
  0,
  -1
);
const SYNTHETIC_MID_WORD_WITH_JOINER = `${String.fromCodePoint(0xd05, 0xd35, 0xd28)}${MALAYALAM_VIRAMA}${ZWJ}${MALAYALAM_KA}`;
const SYNTHETIC_MID_WORD_WITHOUT_JOINER = `${String.fromCodePoint(0xd05, 0xd35, 0xd28)}${MALAYALAM_VIRAMA}${MALAYALAM_KA}`;

function deck(name: string): DeckInfo {
  return { name, image: '', style: null, id: 1, settings: {}, cards: [] };
}

function namesRooted(answer: string, root: string, section = ''): string[] {
  return rootUnderDocumentDeck([deck(answer)], root, section).map(
    (d) => d.name
  );
}

describe('document deck matching — an answer that omits or keeps a legacy joiner', () => {
  it.each([
    ['keeps', `${SYNTHETIC_ENDING_WITH_JOINER}::Sub`],
    ['omits', `${SYNTHETIC_ENDING_WITHOUT_JOINER}::Sub`],
  ])(
    'puts an answer that %s the joiner of its section under that section',
    (_what, answer) => {
      expect(namesRooted(answer, 'Root', SYNTHETIC_ENDING_WITH_JOINER)).toEqual(
        [`Root::${SYNTHETIC_ENDING_WITH_JOINER}::Sub`]
      );
    }
  );

  it.each([
    ['keeps', `Root::${SYNTHETIC_ENDING_WITH_JOINER}::Sub`],
    ['omits', `Root::${SYNTHETIC_ENDING_WITHOUT_JOINER}::Sub`],
  ])(
    'names the sub-deck of an answer that %s the section joiner after the root with the section deck name',
    (_what, answer) => {
      expect(namesRooted(answer, 'Root', SYNTHETIC_ENDING_WITH_JOINER)).toEqual(
        [`Root::${SYNTHETIC_ENDING_WITH_JOINER}::Sub`]
      );
    }
  );

  it('keeps the root name with its joiner when every answer omits it', () => {
    const rooting = createDocumentDeckRooting();

    const rooted = rooting.root(
      [deck(`${SYNTHETIC_ENDING_WITHOUT_JOINER}::Sub`)],
      SYNTHETIC_ENDING_WITH_JOINER
    );

    expect(rooting.finish(rooted).map((d) => d.name)).toEqual([
      `${SYNTHETIC_ENDING_WITH_JOINER}::Sub`,
    ]);
  });

  it('still honours another name a document answer chose for the root', () => {
    const rooting = createDocumentDeckRooting();

    const rooted = rooting.root(
      [deck('Chosen::Sub')],
      SYNTHETIC_ENDING_WITH_JOINER
    );

    expect(rooting.finish(rooted).map((d) => d.name)).toEqual(['Chosen::Sub']);
  });

  it('still matches a Latin root regardless of case', () => {
    expect(namesRooted('root::Sub', 'Root')).toEqual(['Root::Sub']);
  });
});

describe('document deck matching — names that differ only by a joiner', () => {
  it('treats a section that differs from the root only by an ending joiner as the root', () => {
    expect(
      sectionDeckName(
        SYNTHETIC_ENDING_WITH_JOINER,
        SYNTHETIC_ENDING_WITHOUT_JOINER
      )
    ).toBe(SYNTHETIC_ENDING_WITH_JOINER);
  });

  it('keeps a section distinct from the root when they differ by a joiner inside a word', () => {
    expect(
      sectionDeckName(
        SYNTHETIC_MID_WORD_WITH_JOINER,
        SYNTHETIC_MID_WORD_WITHOUT_JOINER
      )
    ).toBe(
      `${SYNTHETIC_MID_WORD_WITH_JOINER}::${SYNTHETIC_MID_WORD_WITHOUT_JOINER}`
    );
  });
});

describe('unnamed document matching — chunks that spell one name with and without a joiner', () => {
  it('nests a deck under the first chosen name when it omits only the ending joiner', () => {
    const rooting = createUnnamedDocumentRooting();
    const first = rooting.root(
      [deck(`${SYNTHETIC_ENDING_WITH_JOINER}::One`), deck('Other::Two')],
      undefined
    );
    const second = rooting.root(
      [deck(`${SYNTHETIC_ENDING_WITHOUT_JOINER}::Three`)],
      undefined
    );

    expect(rooting.finish([...first, ...second]).map((d) => d.name)).toEqual([
      `${SYNTHETIC_ENDING_WITH_JOINER}::One`,
      `${SYNTHETIC_ENDING_WITH_JOINER}::Other::Two`,
      `${SYNTHETIC_ENDING_WITH_JOINER}::Three`,
    ]);
  });
});
