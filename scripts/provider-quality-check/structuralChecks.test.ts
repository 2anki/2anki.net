import type { CardInfo, DeckInfo } from '../../src/lib/claude/ClaudeService';
import { checkStructure } from './structuralChecks';

function card(name: string, back: string, cloze = false): CardInfo {
  return {
    name,
    back,
    cloze,
    tags: [],
    number: 0,
    enableInput: false,
    answer: '',
    media: [],
  };
}

const deck = (cards: CardInfo[]): DeckInfo => ({
  name: 'Deck',
  image: '',
  style: null,
  id: 1,
  settings: {},
  cards,
});

describe('checkStructure', () => {
  it('counts empty fronts, empty backs, duplicates and broken cloze', () => {
    const report = checkStructure([
      deck([
        card('What is H?', 'Hydrogen'),
        card('What is H?', 'Hydrogen'),
        card('What is H? ', 'Hydrogen gas'),
        card('', 'Orphan back'),
        card('Symbol of helium?', ''),
        card('{{c1::Iron}} is Fe', '', true),
        card('{{c1::Mercury is Hg', '', true),
      ]),
    ]);

    expect(report).toEqual({
      generated: true,
      errorName: null,
      deckCount: 1,
      cardCount: 7,
      emptyFronts: 1,
      emptyBacks: 1,
      duplicateFronts: 2,
      duplicateCards: 1,
      malformedCloze: 1,
    });
  });

  it('reports a deck with no cards as not generated', () => {
    expect(checkStructure([deck([])])).toMatchObject({
      generated: false,
      errorName: 'NoCards',
      cardCount: 0,
    });
  });
});
