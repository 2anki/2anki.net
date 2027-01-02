import {
  cardDedupeKey,
  normalizeCardText,
  type DeckInfo,
} from '../../src/lib/claude/ClaudeService';

export interface StructuralReport {
  generated: boolean;
  errorName: string | null;
  deckCount: number;
  cardCount: number;
  emptyFronts: number;
  emptyBacks: number;
  duplicateFronts: number;
  duplicateCards: number;
  malformedCloze: number;
}

const CLOZE_DELETION = /\{\{c\d+::[^{}]+?\}\}/;

function isWellFormedCloze(front: string): boolean {
  const opens = front.split('{{').length - 1;
  const closes = front.split('}}').length - 1;
  return opens > 0 && opens === closes && CLOZE_DELETION.test(front);
}

function repeats(keys: string[]): number {
  const seen = new Set<string>();
  let count = 0;
  for (const key of keys) {
    if (seen.has(key)) count += 1;
    seen.add(key);
  }
  return count;
}

export function failedStructure(errorName: string): StructuralReport {
  return {
    generated: false,
    errorName,
    deckCount: 0,
    cardCount: 0,
    emptyFronts: 0,
    emptyBacks: 0,
    duplicateFronts: 0,
    duplicateCards: 0,
    malformedCloze: 0,
  };
}

export function checkStructure(decks: DeckInfo[]): StructuralReport {
  const cards = decks.flatMap((deck) => deck.cards);
  const fronts = cards.map((card) => normalizeCardText(card.name));
  return {
    generated: cards.length > 0,
    errorName: cards.length > 0 ? null : 'NoCards',
    deckCount: decks.length,
    cardCount: cards.length,
    emptyFronts: fronts.filter((front) => front === '').length,
    emptyBacks: cards.filter(
      (card) => !card.cloze && normalizeCardText(card.back) === ''
    ).length,
    duplicateFronts: repeats(fronts.filter((front) => front !== '')),
    duplicateCards: repeats(cards.map(cardDedupeKey)),
    malformedCloze: cards.filter(
      (card) => card.cloze && !isWellFormedCloze(card.name)
    ).length,
  };
}
