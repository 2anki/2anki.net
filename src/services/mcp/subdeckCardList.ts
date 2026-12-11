import type { McpCard } from './serializeCardsToMarkdown';
import { MAX_CREATE_DECK_CARDS } from './createDeckCardLimit';

export const SUBDECK_CARD_LIST_FILENAME = 'subdecks.2anki-cards.json';

const CARD_LIST_VERSION = 1;

export interface SubdeckCardList {
  title: string;
  cards: McpCard[];
}

export interface SubdeckCardListFile {
  originalname: string;
  size: number;
  buffer: Buffer;
}

export function subdeckCardListFile(
  title: string,
  cards: McpCard[]
): SubdeckCardListFile {
  const buffer = Buffer.from(
    JSON.stringify({ version: CARD_LIST_VERSION, title, cards }),
    'utf-8'
  );
  return {
    originalname: SUBDECK_CARD_LIST_FILENAME,
    size: buffer.byteLength,
    buffer,
  };
}

function toCard(value: unknown): McpCard | null {
  if (typeof value !== 'object' || value == null) {
    return null;
  }
  const { front, back, deck } = value as Record<string, unknown>;
  if (typeof front !== 'string' || front.trim() === '') {
    return null;
  }
  if (typeof back !== 'string') {
    return null;
  }
  if (deck == null) {
    return { front, back };
  }
  return typeof deck === 'string' ? { front, back, deck } : null;
}

function parseCardList(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function readSubdeckCardList(file: {
  originalname: string;
  buffer?: Buffer;
}): SubdeckCardList | null {
  if (file.originalname !== SUBDECK_CARD_LIST_FILENAME || file.buffer == null) {
    return null;
  }
  const parsed = parseCardList(file.buffer.toString('utf-8'));
  if (typeof parsed !== 'object' || parsed == null) {
    return null;
  }
  const { version, title, cards } = parsed as Record<string, unknown>;
  if (
    version !== CARD_LIST_VERSION ||
    typeof title !== 'string' ||
    title.trim() === '' ||
    !Array.isArray(cards) ||
    cards.length === 0 ||
    cards.length > MAX_CREATE_DECK_CARDS
  ) {
    return null;
  }
  const read: McpCard[] = [];
  for (const value of cards) {
    const card = toCard(value);
    if (card == null) {
      return null;
    }
    read.push(card);
  }
  return { title, cards: read };
}
