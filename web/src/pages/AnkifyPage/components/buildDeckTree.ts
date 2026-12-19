import { AnkifyStatsDeck } from '../stats/types';

export interface DeckTreeNode {
  deck: AnkifyStatsDeck;
  depth: number;
  hasChildren: boolean;
  aggregateDue: number;
  aggregateLearning: number;
  aggregateNew: number;
}

interface DeckTotals {
  due: number;
  learning: number;
  new: number;
}

const DECK_SEPARATOR = '::';

const strictAncestorNames = (fullName: string): string[] => {
  const names: string[] = [];
  let index = fullName.indexOf(DECK_SEPARATOR);
  while (index !== -1) {
    names.push(fullName.slice(0, index));
    index = fullName.indexOf(DECK_SEPARATOR, index + 1);
  }
  return names;
};

export const buildDeckTree = (decks: AnkifyStatsDeck[]): DeckTreeNode[] => {
  const totalsByName = new Map<string, DeckTotals>();
  const namesWithChildren = new Set<string>();

  for (const deck of decks) {
    const ancestors = strictAncestorNames(deck.fullName);
    for (const name of ancestors) {
      namesWithChildren.add(name);
    }
    for (const name of [deck.fullName, ...ancestors]) {
      const totals = totalsByName.get(name) ?? { due: 0, learning: 0, new: 0 };
      totals.due += deck.review;
      totals.learning += deck.learning;
      totals.new += deck.new;
      totalsByName.set(name, totals);
    }
  }

  return [...decks]
    .sort((a, b) => a.fullName.localeCompare(b.fullName))
    .map((deck) => {
      const totals = totalsByName.get(deck.fullName);
      return {
        deck,
        depth: deck.depth,
        hasChildren: namesWithChildren.has(deck.fullName),
        aggregateDue: totals?.due ?? 0,
        aggregateLearning: totals?.learning ?? 0,
        aggregateNew: totals?.new ?? 0,
      };
    });
};
