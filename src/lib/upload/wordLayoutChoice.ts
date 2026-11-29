import {
  isWordLayoutRule,
  type RescueSampleCard,
  type WordLayoutRule,
} from '../../types/RescueCandidate';

export interface WordLayoutOffer {
  layout: WordLayoutRule;
  cards: number;
  filled: number;
  sample: RescueSampleCard;
}

export interface WordLayoutChoice {
  cardCount: number;
  blankCount: number;
  offers: WordLayoutOffer[];
  best: WordLayoutRule | null;
  savedLayout: WordLayoutRule | null;
}

export type WordLayoutSource = 'picked' | 'saved';

export interface AppliedWordLayout {
  layout: WordLayoutRule | 'as-is';
  source: WordLayoutSource;
}

export const WORD_LAYOUT_CHOICE_ERROR_NAME = 'WordLayoutChoiceError';

// The message is fixed on purpose: the choice carries the person's own text,
// and an error message ends up in logs.
export class WordLayoutChoiceError extends Error {
  constructor(readonly choice: WordLayoutChoice) {
    super('word_layout_choice');
    this.name = WORD_LAYOUT_CHOICE_ERROR_NAME;
  }
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isOffer(value: unknown): value is WordLayoutOffer {
  if (value == null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  const sample = record.sample as Record<string, unknown> | null | undefined;
  return (
    isWordLayoutRule(record.layout) &&
    isCount(record.cards) &&
    isCount(record.filled) &&
    sample != null &&
    typeof sample.front === 'string' &&
    typeof sample.back === 'string'
  );
}

export function isWordLayoutChoice(value: unknown): value is WordLayoutChoice {
  if (value == null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    isCount(record.cardCount) &&
    isCount(record.blankCount) &&
    Array.isArray(record.offers) &&
    record.offers.every(isOffer) &&
    (record.best === null || isWordLayoutRule(record.best)) &&
    (record.savedLayout === null || isWordLayoutRule(record.savedLayout))
  );
}

export interface WordLayoutChoiceResponse {
  code: 'choose_word_layout';
  card_count: number;
  blank_count: number;
  layouts: WordLayoutOffer[];
  best: WordLayoutRule | null;
  saved_layout: WordLayoutRule | null;
  saved_missed: boolean;
}

export function toWordLayoutChoiceResponse(
  choice: WordLayoutChoice
): WordLayoutChoiceResponse {
  return {
    code: 'choose_word_layout',
    card_count: choice.cardCount,
    blank_count: choice.blankCount,
    layouts: choice.offers,
    best: choice.best,
    saved_layout: choice.savedLayout,
    saved_missed: choice.savedLayout != null,
  };
}

export function blankShareBucket(choice: WordLayoutChoice): string {
  const share =
    choice.cardCount === 0 ? 1 : choice.blankCount / choice.cardCount;
  if (share >= 1) return '100';
  if (share >= 0.75) return '75-99';
  return '50-74';
}

const WORD_LAYOUT_FIELDS = ['ask-word-layout', 'word-layout'];

export function withoutWordLayoutFields(
  options: Record<string, unknown>
): Record<string, unknown> {
  const kept = Object.fromEntries(
    Object.entries(options).filter(([key]) => !WORD_LAYOUT_FIELDS.includes(key))
  );
  if (isWordLayoutRule(kept['rescue-rule'])) delete kept['rescue-rule'];
  return kept;
}
