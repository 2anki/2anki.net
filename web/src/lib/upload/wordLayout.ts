import type { WordLayoutRule } from '@server/types/RescueCandidate';

export type { WordLayoutRule };

export const WORD_LAYOUT_RULES = [
  'next-line',
  'labels',
  'line-break',
  'term-definition',
] as const satisfies readonly WordLayoutRule[];

export const ASK_WORD_LAYOUT_FIELD = 'ask-word-layout';
export const WORD_LAYOUT_OPTION = 'word-layout';
export const WORD_LAYOUT_PICK_FIELD = 'rescue-rule';
export const WORD_LAYOUT_AS_IS = 'as-is';

export type WordLayoutPick = WordLayoutRule | 'claude';

export type SavedWordLayout = WordLayoutRule | 'auto';

export interface WordLayoutOffer {
  layout: WordLayoutRule;
  cards: number;
  filled: number;
  sample: { front: string; back: string };
}

export interface WordLayoutPrompt {
  cardCount: number;
  blankCount: number;
  layouts: WordLayoutOffer[];
  best: WordLayoutRule | null;
  savedLayout: WordLayoutRule | null;
}

export function isWordLayoutRule(value: unknown): value is WordLayoutRule {
  return (
    typeof value === 'string' &&
    (WORD_LAYOUT_RULES as readonly string[]).includes(value)
  );
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function readOffer(value: unknown): WordLayoutOffer | null {
  if (value == null || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const sample = record.sample as Record<string, unknown> | null | undefined;
  if (
    !isWordLayoutRule(record.layout) ||
    !isCount(record.cards) ||
    !isCount(record.filled) ||
    sample == null ||
    typeof sample.front !== 'string' ||
    typeof sample.back !== 'string'
  ) {
    return null;
  }
  return {
    layout: record.layout,
    cards: record.cards,
    filled: record.filled,
    sample: { front: sample.front, back: sample.back },
  };
}

export function readWordLayoutPrompt(body: unknown): WordLayoutPrompt | null {
  if (body == null || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  if (record.code !== 'choose_word_layout') return null;
  const offers = Array.isArray(record.layouts)
    ? record.layouts
        .map(readOffer)
        .filter((offer): offer is WordLayoutOffer => offer != null)
    : [];
  const layouts = WORD_LAYOUT_RULES.flatMap((layout) =>
    offers.filter((offer) => offer.layout === layout).slice(0, 1)
  );
  const best = isWordLayoutRule(record.best) ? record.best : null;
  return {
    cardCount: isCount(record.card_count) ? record.card_count : 0,
    blankCount: isCount(record.blank_count) ? record.blank_count : 0,
    layouts,
    best: layouts.some((offer) => offer.layout === best) ? best : null,
    savedLayout: isWordLayoutRule(record.saved_layout)
      ? record.saved_layout
      : null,
  };
}

export function preselectedWordLayout(
  prompt: WordLayoutPrompt
): WordLayoutRule | null {
  const { layouts } = prompt;
  if (layouts.length === 0) return null;
  if (layouts.length === 1 && layouts[0].layout === 'next-line') return null;
  return prompt.best ?? layouts[0].layout;
}

function isWordFile(file: File): boolean {
  return /\.docx$/i.test(file.name);
}

export function asksWordLayout(formData: FormData, files: File[]): boolean {
  return (
    files.length === 1 &&
    isWordFile(files[0]) &&
    !formData.has(WORD_LAYOUT_PICK_FIELD) &&
    formData.get(WORD_LAYOUT_OPTION) !== WORD_LAYOUT_AS_IS &&
    formData.get('claude-ai-flashcards') !== 'true'
  );
}

export function readSavedWordLayout(value: unknown): SavedWordLayout {
  return isWordLayoutRule(value) ? value : 'auto';
}

const SHEET_FILE = /\.(csv|tsv|xlsx|xls)$/i;

export function isSpreadsheetName(name: string): boolean {
  return SHEET_FILE.test(name);
}
