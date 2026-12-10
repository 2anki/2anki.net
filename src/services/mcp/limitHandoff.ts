import { startOfNextMonthUtc } from '../../lib/User/startOfMonthUtc';

export type LimitHandoffState = 'part_delivered' | 'saved' | 'not_made';

export interface LimitHandoffLink {
  label: string;
  url: string;
}

export interface LimitHandoffFields {
  state: LimitHandoffState;
  cards_delivered: number;
  cards_saved: number;
  saved_until?: string;
  free_resets_on: string;
  fits_free_after_reset?: boolean;
  link: LimitHandoffLink;
}

export interface LimitHandoff {
  notice: string;
  fields: LimitHandoffFields;
}

const PLAIN_PLANS_LABEL = '2anki plans';
const SHARE_LINK_LINE =
  'Show the link line above exactly as written, on its own line.';

function longDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function cardsOf(count: number): string {
  return count === 1 ? '1 card' : `${count} cards`;
}

function savedCardsLabel(count: number): string {
  return count === 1
    ? 'Plans for the 1 saved card'
    : `Plans for the ${count} saved cards`;
}

function linkLine(link: LimitHandoffLink): string {
  return `${link.label}: ${link.url}`;
}

// Lines left out for having no answer still take up room in the allowance when
// the same source is converted again. When only they push the deck over it,
// neither "fits" nor "over the limit" is true of the cards the user can see.
function fitsFreeAfterReset(
  totalCards: number | null,
  cardLimit: number,
  leftOut = 0
): boolean | null {
  if (totalCards == null) {
    return null;
  }
  if (totalCards > cardLimit) {
    return false;
  }
  return totalCards + leftOut <= cardLimit ? true : null;
}

function resetLine(
  reset: Date,
  fits: boolean | null,
  cardLimit: number
): string {
  const resets = `Free cards reset on ${longDate(reset)}.`;
  if (fits == null) {
    return resets;
  }
  return fits
    ? `${resets} Ask your chat again after that and the full deck fits.`
    : `${resets} A deck this size is over the free monthly limit of ${cardLimit} cards.`;
}

export function partialHandoff(
  url: string,
  delivered: number,
  heldBack: number,
  leftOut: number,
  savedUntil: Date | null,
  cardLimit: number,
  now: Date = new Date()
): LimitHandoff {
  const total = delivered + heldBack;
  const fits = fitsFreeAfterReset(total, cardLimit, leftOut);
  const reset = startOfNextMonthUtc(now);
  const others =
    heldBack === 1 ? 'The other card' : `The other ${heldBack} cards`;
  const link: LimitHandoffLink = {
    label: savedUntil == null ? PLAIN_PLANS_LABEL : savedCardsLabel(heldBack),
    url,
  };
  return {
    notice: [
      `This deck has ${delivered} of its ${total} cards, which is what was left of this month's free cards.`,
      savedUntil == null
        ? `${others} could not be saved this time.`
        : `${others} ${heldBack === 1 ? 'is' : 'are'} saved on your 2anki account until ${longDate(savedUntil)}.`,
      resetLine(reset, fits, cardLimit),
      linkLine(link),
      SHARE_LINK_LINE,
    ].join('\n'),
    fields: {
      state: 'part_delivered',
      cards_delivered: delivered,
      cards_saved: savedUntil == null ? 0 : heldBack,
      ...(savedUntil == null ? {} : { saved_until: isoDate(savedUntil) }),
      free_resets_on: isoDate(reset),
      ...(fits == null ? {} : { fits_free_after_reset: fits }),
      link,
    },
  };
}

export function heldHandoff(
  url: string,
  cardCount: number,
  savedUntil: Date,
  cardLimit: number,
  now: Date = new Date()
): LimitHandoff {
  const reset = startOfNextMonthUtc(now);
  const fits = cardCount <= cardLimit;
  const link: LimitHandoffLink = { label: savedCardsLabel(cardCount), url };
  const saved =
    cardCount === 1
      ? 'The 1 card is saved'
      : `The ${cardCount} cards are saved`;
  return {
    notice: [
      "No deck file was made, because this deck would go over this month's free cards.",
      `${saved} on your 2anki account until ${longDate(savedUntil)}.`,
      resetLine(reset, fits, cardLimit),
      linkLine(link),
      SHARE_LINK_LINE,
    ].join('\n'),
    fields: {
      state: 'saved',
      cards_delivered: 0,
      cards_saved: cardCount,
      saved_until: isoDate(savedUntil),
      free_resets_on: isoDate(reset),
      fits_free_after_reset: fits,
      link,
    },
  };
}

export function handoffRefusal(
  url: string,
  cardCount: number | undefined,
  cardLimit: number,
  now: Date = new Date()
): LimitHandoff {
  const reset = startOfNextMonthUtc(now);
  const fits = fitsFreeAfterReset(
    cardCount != null && cardCount > 0 ? cardCount : null,
    cardLimit
  );
  const link: LimitHandoffLink = { label: PLAIN_PLANS_LABEL, url };
  return {
    notice: [
      "This deck was not made or saved, because it would go over this month's free cards.",
      resetLine(reset, fits, cardLimit),
      linkLine(link),
      SHARE_LINK_LINE,
    ].join('\n'),
    fields: {
      state: 'not_made',
      cards_delivered: 0,
      cards_saved: 0,
      free_resets_on: isoDate(reset),
      ...(fits == null ? {} : { fits_free_after_reset: fits }),
      link,
    },
  };
}

export function allowanceUsedNotice(now: Date = new Date()): string {
  return `This month's free cards are used up, and they reset on ${longDate(startOfNextMonthUtc(now))}.`;
}

export function cardsSavedSummary(cardCount: number): string {
  return `Deck saved. ${cardsOf(cardCount)}.`;
}
