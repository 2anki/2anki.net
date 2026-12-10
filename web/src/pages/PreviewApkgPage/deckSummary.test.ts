// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { cardListText, sharedDeckName } from './deckSummary';

const deck = (fullName: string) => ({
  id: fullName.length,
  fullName,
  path: fullName.split('::'),
  cardCount: 1,
});

describe('cardListText', () => {
  it('reads the visible text of a rendered card side', () => {
    expect(
      cardListText(
        '<style>.card{color:red}</style><div>Which nerve\n  supplies <b>the deltoid</b>?</div><script>var x = 1;</script>'
      )
    ).toBe('Which nerve supplies the deltoid?');
  });

  it('returns an empty string for an image-only side', () => {
    expect(cardListText('<img src="a.png">')).toBe('');
  });
});

describe('sharedDeckName', () => {
  it('names a single deck', () => {
    expect(sharedDeckName([deck('Pharmacology')])).toBe('Pharmacology');
  });

  it('names the parent deck that every subdeck sits under', () => {
    expect(
      sharedDeckName([
        deck('Pharmacology'),
        deck('Pharmacology::Beta blockers'),
        deck('Pharmacology::Diuretics'),
      ])
    ).toBe('Pharmacology');
  });

  it('has no single name for decks with different parents', () => {
    expect(sharedDeckName([deck('Biology'), deck('Chemistry')])).toBeNull();
  });

  it('has no name before the deck list arrives', () => {
    expect(sharedDeckName([])).toBeNull();
  });
});
