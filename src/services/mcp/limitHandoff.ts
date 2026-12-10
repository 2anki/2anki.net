import {
  cardAllowanceFor,
  MONTHLY_CARD_LIMIT,
} from '../../usecases/users/CheckMonthlyCardLimitUseCase';
import { startOfNextMonthUtc } from '../../lib/User/startOfMonthUtc';

export type LimitHandoffState = 'part_delivered' | 'saved' | 'not_made';

export interface FreeCardTerms {
  deckCap: number | null;
  afterResetCap: number | null;
}

type KnownAfterResetCap = FreeCardTerms & { afterResetCap: number };

export function freeCardTerms(
  deckCap: number | null,
  disposableEmail: boolean
): FreeCardTerms {
  return {
    deckCap,
    afterResetCap: cardAllowanceFor({
      cards_used: 0,
      disposable_email: disposableEmail,
    }).remaining,
  };
}

export const UNKNOWN_FREE_TERMS: FreeCardTerms = {
  deckCap: null,
  afterResetCap: null,
};

export function onThrowawayTerms(
  terms: FreeCardTerms
): terms is KnownAfterResetCap {
  return (
    terms.afterResetCap != null && terms.afterResetCap < MONTHLY_CARD_LIMIT
  );
}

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
  afterResetCap: number | null,
  leftOut = 0
): boolean | null {
  if (totalCards == null || afterResetCap == null) {
    return null;
  }
  if (totalCards > afterResetCap) {
    return false;
  }
  return totalCards + leftOut <= afterResetCap ? true : null;
}

export function deckCapReason(deckCap: number): string {
  return `an account with a throwaway email address can convert at most ${deckCap} cards at once`;
}

export const DECK_CAP_WAY_OUT =
  'Change the account to a permanent email address on 2anki.net to convert more at once, or pick a plan.';

function tooBigAfterReset(terms: FreeCardTerms): string {
  return onThrowawayTerms(terms)
    ? `A deck this size still won't fit after that, because ${deckCapReason(terms.afterResetCap)}. ${DECK_CAP_WAY_OUT}`
    : `A deck this size is over the free monthly limit of ${MONTHLY_CARD_LIMIT} cards.`;
}

function resetLine(
  reset: Date,
  fits: boolean | null,
  terms: FreeCardTerms
): string {
  const resets = `Free cards reset on ${longDate(reset)}.`;
  if (fits == null) {
    return resets;
  }
  return fits
    ? `${resets} Ask your chat again after that and the full deck fits.`
    : `${resets} ${tooBigAfterReset(terms)}`;
}

export function partialHandoff(
  url: string,
  delivered: number,
  heldBack: number,
  leftOut: number,
  savedUntil: Date | null,
  terms: FreeCardTerms,
  now: Date = new Date()
): LimitHandoff {
  const { deckCap } = terms;
  const total = delivered + heldBack;
  const fits =
    deckCap == null
      ? fitsFreeAfterReset(total, terms.afterResetCap, leftOut)
      : false;
  const reset = startOfNextMonthUtc(now);
  const others =
    heldBack === 1 ? 'The other card' : `The other ${heldBack} cards`;
  const link: LimitHandoffLink = {
    label: savedUntil == null ? PLAIN_PLANS_LABEL : savedCardsLabel(heldBack),
    url,
  };
  return {
    notice: [
      deckCap == null
        ? `This deck has ${delivered} of its ${total} cards, which is what was left of this month's free cards.`
        : `This deck has ${delivered} of its ${total} cards, because ${deckCapReason(deckCap)}.`,
      savedUntil == null
        ? `${others} could not be saved this time.`
        : `${others} ${heldBack === 1 ? 'is' : 'are'} saved on your 2anki account until ${longDate(savedUntil)}.`,
      deckCap == null ? resetLine(reset, fits, terms) : DECK_CAP_WAY_OUT,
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
  terms: FreeCardTerms,
  now: Date = new Date()
): LimitHandoff {
  const { deckCap } = terms;
  const reset = startOfNextMonthUtc(now);
  const fits =
    deckCap == null
      ? fitsFreeAfterReset(cardCount, terms.afterResetCap)
      : false;
  const link: LimitHandoffLink = { label: savedCardsLabel(cardCount), url };
  const saved =
    cardCount === 1
      ? 'The 1 card is saved'
      : `The ${cardCount} cards are saved`;
  return {
    notice: [
      deckCap == null
        ? "No deck file was made, because this deck would go over this month's free cards."
        : `No deck file was made, because ${deckCapReason(deckCap)}.`,
      `${saved} on your 2anki account until ${longDate(savedUntil)}.`,
      deckCap == null ? resetLine(reset, fits, terms) : DECK_CAP_WAY_OUT,
      linkLine(link),
      SHARE_LINK_LINE,
    ].join('\n'),
    fields: {
      state: 'saved',
      cards_delivered: 0,
      cards_saved: cardCount,
      saved_until: isoDate(savedUntil),
      free_resets_on: isoDate(reset),
      ...(fits == null ? {} : { fits_free_after_reset: fits }),
      link,
    },
  };
}

export function handoffRefusal(
  url: string,
  cardCount: number | undefined,
  terms: FreeCardTerms,
  now: Date = new Date()
): LimitHandoff {
  const { deckCap } = terms;
  const reset = startOfNextMonthUtc(now);
  const fits =
    deckCap == null
      ? fitsFreeAfterReset(
          cardCount != null && cardCount > 0 ? cardCount : null,
          terms.afterResetCap
        )
      : false;
  const link: LimitHandoffLink = { label: PLAIN_PLANS_LABEL, url };
  return {
    notice: [
      deckCap == null
        ? "This deck was not made or saved, because it would go over this month's free cards."
        : `This deck was not made or saved, because ${deckCapReason(deckCap)}.`,
      deckCap == null ? resetLine(reset, fits, terms) : DECK_CAP_WAY_OUT,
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
