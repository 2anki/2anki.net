import {
  monthlyLimitRefusalBody,
  monthlyLimitWallPath,
} from './monthlyLimitRefusal';

const RESET_ON = '2026-12-01T00:00:00.000Z';

describe('monthlyLimitWallPath', () => {
  it('puts the cards used, the limit and the reset date on the card limit wall', () => {
    const path = monthlyLimitWallPath({
      cards_used: 80,
      limit: 100,
      reset_on: RESET_ON,
    });

    const url = new URL(path, 'https://2anki.net');
    expect(url.pathname).toBe('/limit');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      kind: 'card_count',
      used: '80',
      limit: '100',
      reset_on: RESET_ON,
    });
  });

  it('keeps the card limit prefix the connector matches on', () => {
    expect(
      monthlyLimitWallPath({ cards_used: 100, limit: 100, reset_on: RESET_ON })
    ).toMatch(/^\/limit\?kind=card_count&/);
  });
});

describe('monthlyLimitRefusalBody', () => {
  it('copies only the usage fields from an error-shaped source', () => {
    const source = Object.assign(new Error('Monthly card limit reached'), {
      cards_used: 100,
      limit: 100,
      candidate: 21,
      reset_on: RESET_ON,
    });

    expect(monthlyLimitRefusalBody(source)).toEqual({
      code: 'monthly_limit',
      cards_used: 100,
      limit: 100,
      reset_on: RESET_ON,
    });
  });
});

describe('a refusal at the per-deck cap of a throwaway-email account', () => {
  const usage = {
    cards_used: 30,
    limit: 100,
    reset_on: RESET_ON,
    deck_cap: 21,
  };

  it('puts the per-deck cap on the card limit wall', () => {
    const url = new URL(monthlyLimitWallPath(usage), 'https://2anki.net');

    expect(url.searchParams.get('deck_cap')).toBe('21');
  });

  it('puts the per-deck cap in the refusal body', () => {
    expect(monthlyLimitRefusalBody(usage)).toEqual({
      code: 'monthly_limit',
      cards_used: 30,
      limit: 100,
      reset_on: RESET_ON,
      deck_cap: 21,
    });
  });

  it('leaves the cap out of a refusal at the monthly limit', () => {
    const atMonth = { ...usage, deck_cap: null };

    expect(monthlyLimitRefusalBody(atMonth)).not.toHaveProperty('deck_cap');
    expect(
      new URL(
        monthlyLimitWallPath(atMonth),
        'https://2anki.net'
      ).searchParams.has('deck_cap')
    ).toBe(false);
  });
});
