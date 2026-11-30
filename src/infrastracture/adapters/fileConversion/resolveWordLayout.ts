import { answeredCards, type DeckParser } from '../../../lib/parser/DeckParser';
import { toSampleText } from '../../../lib/parser/induction/toSampleText';
import {
  toRescueSample,
  WORD_LAYOUT_RULES,
  type WordLayoutRule,
} from '../../../types/RescueCandidate';
import type {
  WordLayoutChoice,
  WordLayoutOffer,
} from '../../../lib/upload/wordLayoutChoice';
import { forceWordLayout } from './pairWordQuestionParagraphs';

const BEST_LAYOUT_TIE_ORDER: readonly WordLayoutRule[] = [
  'labels',
  'line-break',
  'term-definition',
  'next-line',
];

export function forcedWordHtml(
  wordHtml: string,
  layout: WordLayoutRule
): string | null {
  const forced = forceWordLayout(wordHtml, layout);
  return forced === wordHtml ? null : forced;
}

export function fillsTheBacks(parser: DeckParser): boolean {
  return parser.totalCardCount() > 0 && parser.blankBackCount === 0;
}

async function offerFor(
  wordHtml: string,
  layout: WordLayoutRule,
  measure: (html: string) => Promise<DeckParser | null>
): Promise<WordLayoutOffer | null> {
  const html = forcedWordHtml(wordHtml, layout);
  if (html == null) return null;
  const parser = await measure(html);
  if (parser == null || !fillsTheBacks(parser)) return null;
  const answered = answeredCards(parser.payload);
  const [sample] = toRescueSample(answered.slice(0, 1), toSampleText);
  if (sample == null) return null;
  return {
    layout,
    cards: parser.totalCardCount(),
    filled: answered.length,
    sample,
  };
}

function bestContenders(offers: WordLayoutOffer[]): WordLayoutOffer[] {
  const labelsFit = offers.some((offer) => offer.layout === 'labels');
  return labelsFit
    ? offers.filter((offer) => offer.layout !== 'term-definition')
    : offers;
}

function bestOffer(offers: WordLayoutOffer[]): WordLayoutRule | null {
  const contenders = bestContenders(offers);
  const most = Math.max(0, ...contenders.map((offer) => offer.filled));
  return (
    BEST_LAYOUT_TIE_ORDER.find((layout) =>
      contenders.some(
        (offer) => offer.layout === layout && offer.filled === most
      )
    ) ?? null
  );
}

export async function wordLayoutDryRun(input: {
  wordHtml: string;
  delivered: DeckParser;
  savedLayout: WordLayoutRule | null;
  measure: (html: string) => Promise<DeckParser | null>;
}): Promise<WordLayoutChoice> {
  const offers: WordLayoutOffer[] = [];
  for (const layout of WORD_LAYOUT_RULES) {
    const offer = await offerFor(input.wordHtml, layout, input.measure);
    if (offer != null) offers.push(offer);
  }
  return {
    cardCount: input.delivered.totalCardCount(),
    blankCount: input.delivered.blankBackCount,
    offers,
    best: bestOffer(offers),
    savedLayout: input.savedLayout,
  };
}
