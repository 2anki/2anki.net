import { describe, expect, it } from 'vitest';
import {
  giftAlreadyHad,
  giftOfferOf,
  parseAiGiftStatus,
  type AiGiftStatus,
} from './aiGift';

const TERMS = {
  credits: 100,
  validDays: 7,
  endsAt: '2026-12-04T22:00:00.000Z',
  feedbackDue: false,
};

describe('parseAiGiftStatus', () => {
  it('reads an open gift with whether this account has credits', () => {
    expect(
      parseAiGiftStatus({
        state: 'open',
        hasCredits: true,
        claudeDefaultForPdf: true,
        ...TERMS,
      })
    ).toMatchObject({
      state: 'open',
      hasCredits: true,
      claudeDefaultForPdf: true,
    });
  });

  it.each([
    [
      'the day new grants stop',
      '2026-12-31T12:00:00.000Z',
      '2026-12-31T12:00:00.000Z',
    ],
    ['nothing when the server sends no date', 42, undefined],
  ])('reads %s from an open gift', (_label, sent, read) => {
    const status = parseAiGiftStatus({
      state: 'open',
      hasCredits: false,
      claimsCloseAt: sent,
      ...TERMS,
    });

    expect(status.state === 'open' ? status.claimsCloseAt : 'not open').toBe(
      read
    );
  });

  it('reads a grant with its clock', () => {
    expect(
      parseAiGiftStatus({
        state: 'claimed',
        hasCredits: true,
        expiresAt: '2026-12-02T12:00:00.000Z',
        firstUsed: true,
        ...TERMS,
        credits: 70,
      })
    ).toMatchObject({ state: 'claimed', credits: 70, firstUsed: true });
  });

  it('reads a closed gift for an account that already had its grant', () => {
    expect(
      parseAiGiftStatus({ state: 'closed', feedbackDue: false, hadGift: true })
    ).toEqual({ state: 'closed', feedbackDue: false, hadGift: true });
  });

  it('treats anything it cannot read as closed', () => {
    expect(parseAiGiftStatus({ state: 'open', credits: 100 })).toEqual({
      state: 'closed',
      feedbackDue: false,
    });
    expect(parseAiGiftStatus(null)).toEqual({
      state: 'closed',
      feedbackDue: false,
    });
  });
});

describe('giftOfferOf', () => {
  it('offers a signed-out visitor the gift without credits', () => {
    expect(
      giftOfferOf(
        parseAiGiftStatus({ state: 'open', hasCredits: false, ...TERMS })
      )
    ).toMatchObject({ hasCredits: false, credits: 100, expiresAt: null });
  });

  it('gives a grant in use its end date, and an unused one none', () => {
    const status = (firstUsed: boolean) =>
      parseAiGiftStatus({
        state: 'claimed',
        hasCredits: true,
        expiresAt: '2026-12-02T12:00:00.000Z',
        firstUsed,
        ...TERMS,
      });

    expect(giftOfferOf(status(true))?.expiresAt).toBe(
      '2026-12-02T12:00:00.000Z'
    );
    expect(giftOfferOf(status(false))?.expiresAt).toBeNull();
  });

  it.each([
    { state: 'closed', feedbackDue: false },
    { state: 'full', feedbackDue: false },
    {
      state: 'claimed',
      hasCredits: false,
      expiresAt: '2026-12-02T12:00:00.000Z',
      firstUsed: true,
      ...TERMS,
      credits: 0,
    },
  ])('offers nothing for %j', (raw) => {
    expect(giftOfferOf(parseAiGiftStatus(raw))).toBeNull();
  });
});

describe('giftAlreadyHad', () => {
  const claimed = (credits: number, hasCredits: boolean): AiGiftStatus => ({
    state: 'claimed',
    ...TERMS,
    credits,
    hasCredits,
    expiresAt: '2026-12-08T12:00:00.000Z',
  });

  it.each<[string, AiGiftStatus | null, boolean]>([
    [
      'a grant that has ended',
      { state: 'closed', feedbackDue: false, hadGift: true },
      true,
    ],
    ['a spent grant', claimed(0, false), true],
    ['an unknown status', null, false],
    [
      'a closed gift with no grant',
      { state: 'closed', feedbackDue: false },
      false,
    ],
    ['a full gift', { state: 'full', feedbackDue: false }, false],
    [
      'an open gift',
      {
        state: 'open',
        hasCredits: true,
        claimsCloseAt: '2026-12-31T12:00:00.000Z',
        ...TERMS,
      },
      false,
    ],
    ['a grant with credits left', claimed(70, true), false],
    ['a paying account still holding credits', claimed(70, false), false],
  ])('answers for %s', (_case, status, had) => {
    expect(giftAlreadyHad(status)).toBe(had);
  });
});
