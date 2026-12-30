import { useMemo, useState } from 'react';
import type { DeckRow } from '../helpers/toDeckRows';
import {
  MAX_SELECTED_DECKS,
  selectableDeck,
  type SelectableDeck,
} from '../helpers/selectableDeck';

export type SelectAllState = 'none' | 'some' | 'all';

function keysOf(rows: DeckRow[]): string[] {
  const keys = new Set<string>();
  for (const row of rows) {
    const deck = selectableDeck(row);
    if (deck != null) keys.add(deck.key);
  }
  return [...keys];
}

function selectAllStateFor(selectedVisible: number, visible: number) {
  if (selectedVisible === 0) return 'none';
  if (selectedVisible === visible) return 'all';
  return 'some';
}

export function useDeckSelection(allRows: DeckRow[], visibleRows: DeckRow[]) {
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);

  const decksByKey = useMemo(() => {
    const decks = new Map<string, SelectableDeck>();
    for (const row of allRows) {
      const deck = selectableDeck(row);
      if (deck != null && !decks.has(deck.key)) decks.set(deck.key, deck);
    }
    return decks;
  }, [allRows]);

  const visibleKeys = useMemo(() => keysOf(visibleRows), [visibleRows]);

  const selectedDecks = selectedKeys.flatMap((key) => {
    const deck = decksByKey.get(key);
    return deck == null ? [] : [deck];
  });
  const currentKeys = selectedDecks.map((deck) => deck.key);
  const selected = new Set(currentKeys);
  const canSelectMore = currentKeys.length < MAX_SELECTED_DECKS;
  const selectedVisible = visibleKeys.filter((key) => selected.has(key));
  const selectAllState: SelectAllState = selectAllStateFor(
    selectedVisible.length,
    visibleKeys.length
  );

  function toggle(key: string) {
    if (selected.has(key)) {
      setSelectedKeys(currentKeys.filter((current) => current !== key));
    } else if (canSelectMore) {
      setSelectedKeys([...currentKeys, key]);
    }
  }

  function toggleAll() {
    if (selectAllState === 'all') {
      const visible = new Set(visibleKeys);
      setSelectedKeys(currentKeys.filter((key) => !visible.has(key)));
      return;
    }
    const additions = visibleKeys.filter((key) => !selected.has(key));
    setSelectedKeys(
      [...currentKeys, ...additions].slice(0, MAX_SELECTED_DECKS)
    );
  }

  return {
    enabled: decksByKey.size >= 2,
    selectedDecks,
    isSelected: (key: string) => selected.has(key),
    canSelectMore,
    selectAllState,
    selectAllDisabled:
      visibleKeys.length === 0 || (selectAllState !== 'all' && !canSelectMore),
    toggle,
    toggleAll,
    clear: () => setSelectedKeys([]),
  };
}
