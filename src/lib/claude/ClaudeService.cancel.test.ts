import { vi } from 'vitest';

// The real chunk fan-out, truncation retry and spend guard, with the Anthropic
// SDK, the database readers and the events sink faked at the edge. Every chunk
// of the first round comes back truncated, so each would be sent again as two
// halves; the job is cancelled when the first call comes back.
const FIRST_ROUND = 8;

const edge = vi.hoisted(() => {
  const events: { name: string; props: Record<string, unknown> }[] = [];
  const state = {
    started: 0,
    finished: 0,
    gift: null as null | { id: number; credits: number },
  };
  return { events, state };
});

vi.mock('@anthropic-ai/sdk', async () => {
  const actual =
    await vi.importActual<typeof import('@anthropic-ai/sdk')>(
      '@anthropic-ai/sdk'
    );
  const stream = () => {
    const index = edge.state.started++;
    const message = new Promise((resolve) => setTimeout(resolve, 3)).then(
      () => {
        edge.state.finished += 1;
        return {
          id: `msg_${index}`,
          content: [
            {
              type: 'text',
              text: JSON.stringify([
                { deck: 'D', cards: [{ q: `Front ${index}`, a: 'Back' }] },
              ]),
            },
          ],
          stop_reason: index < 8 ? 'max_tokens' : 'end_turn',
          usage: { input_tokens: 1000, output_tokens: 1000 },
        };
      }
    );
    return { on: () => undefined, finalMessage: () => message };
  };
  return {
    ...actual,
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { messages: { stream, create: vi.fn() } };
    }),
  };
});

vi.mock('../../data_layer', () => ({ getDatabase: () => ({}) }));

vi.mock('../../data_layer/createAiCreditReaders', () => ({
  createAiCreditReaders: () => ({
    getPlanInputs: async () => ({
      passes: [],
      subscriptions: [],
      patreon: false,
      ankifyAccess: false,
    }),
    sumActiveCredits: async () => 250,
    sumActivePurchasedCredits: async () => 250,
    activeGrantWindow: async () => ({
      windowStart: new Date('2026-11-20T00:00:00.000Z'),
      windowEnd: new Date('2027-02-18T00:00:00.000Z'),
    }),
    activeGrantsLeft: async () => [
      {
        id: 1,
        expiresAt: new Date('2027-02-18T00:00:00.000Z'),
        creditsLeft: 250,
      },
    ],
    userCostSince: async () => 0,
    userCostSplitSince: async () => ({ costUsd: 0, boughtCredits: 0 }),
  }),
}));

vi.mock('../../data_layer/createAiGiftReaders', () => ({
  createAiGiftReaders: () => ({
    isEnabled: async () => edge.state.gift != null,
    findGrant: async () =>
      edge.state.gift == null
        ? null
        : {
            id: edge.state.gift.id,
            userId: 41,
            credits: edge.state.gift.credits,
            claimedAt: new Date('2026-11-28T10:00:00.000Z'),
            expiresAt: new Date('2099-12-04T22:00:00.000Z'),
            firstUsedAt: new Date('2026-11-28T10:30:00.000Z'),
          },
    giftCostSince: async () => 0,
  }),
  markAiGiftFirstUse: async () => false,
}));

vi.mock('../../data_layer/AiUsageMetricsRepository', async (importActual) => {
  const actual =
    await importActual<
      typeof import('../../data_layer/AiUsageMetricsRepository')
    >();
  class QuietUsageReader {
    userRecordedCostSince = async () => 0;
    eventCountSince = async () => 0;
    anonymousPassRecordedCostSince = async () => 0;
    anonymousPassEventCountSince = async () => 0;
  }
  return { ...actual, AiUsageMetricsRepository: QuietUsageReader };
});

vi.mock('../../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({
    record: (event: { name: string; props: Record<string, unknown> }) =>
      edge.events.push(event),
    flushDurable: () => Promise.resolve(),
  }),
  resetEventsSinkForTesting: () => undefined,
}));

import {
  AiCreditsTrippedWithSalvage,
  CHUNK_SIZE,
  chunkHtmlByDetails,
  generateDeckInfo,
} from './ClaudeService';
import { resetAiSpendClaims } from './aiSpendGuard';
import { resetInflightReservations } from './aiCredits/inflightReservations';
import { runCancellableConversion } from './conversionCancel';

const USER = 41;

function documentOfLength(target: number): string {
  const unit = `<details><summary>Q</summary>${'x'.repeat(180)}</details>`;
  return unit.repeat(Math.ceil(target / unit.length));
}

const EIGHT_CHUNKS = documentOfLength(CHUNK_SIZE * 7.25);

function convert(options: Record<string, unknown>) {
  return generateDeckInfo(
    EIGHT_CHUNKS,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { userId: USER, ...options }
  );
}

function billedCalls(): number {
  return edge.events.filter((event) => event.name === 'ai_usage_recorded')
    .length;
}

function cardsIn(decks: { cards: unknown[] }[]): number {
  return decks.reduce((sum, deck) => sum + deck.cards.length, 0);
}

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  edge.events.length = 0;
  edge.state.started = 0;
  edge.state.finished = 0;
  edge.state.gift = null;
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => vi.restoreAllMocks());

function cancelledAfterFirstCallCameBack(options: Record<string, unknown>) {
  return runCancellableConversion(
    { jobId: 'job-ws', cancelled: async () => edge.state.finished >= 1 },
    () => convert(options)
  ).catch((caught: unknown) => caught);
}

describe('an 8-chunk document of a paying account cancelled after the first Claude call came back', () => {
  const options = { isPaying: true };

  it('sends none of the halves the truncated chunks would retry', async () => {
    expect(chunkHtmlByDetails(EIGHT_CHUNKS)).toHaveLength(FIRST_ROUND);

    await cancelledAfterFirstCallCameBack(options);

    expect(edge.state.started).toBe(FIRST_ROUND);
  });

  it('bills only the calls that were made', async () => {
    await cancelledAfterFirstCallCameBack(options);

    expect(billedCalls()).toBe(FIRST_ROUND);
  });

  it('keeps the cards of the calls that finished', async () => {
    const error = await cancelledAfterFirstCallCameBack(options);

    expect(error).toBeInstanceOf(AiCreditsTrippedWithSalvage);
    expect(cardsIn((error as AiCreditsTrippedWithSalvage).salvagedDecks)).toBe(
      FIRST_ROUND
    );
  });
});

describe.each([
  [
    'bought credits (250 credits, 5 holds)',
    { isPaying: false, boughtCredits: true },
    null,
    5,
  ],
  [
    'the gift (100 credits, 2 holds)',
    { isPaying: false, aiGift: 'only' },
    { id: 9, credits: 100 },
    2,
  ],
])(
  'an 8-chunk document on %s cancelled after the first Claude call came back',
  (_who, options, gift, holds) => {
    beforeEach(() => {
      edge.state.gift = gift;
    });

    it('starts no call that was waiting for a hold when the job was cancelled', async () => {
      await cancelledAfterFirstCallCameBack(options);

      expect(edge.state.started).toBe(holds);
    });

    it('bills only the calls that were made', async () => {
      await cancelledAfterFirstCallCameBack(options);

      expect(billedCalls()).toBe(holds);
    });

    it('keeps the cards of the calls that finished', async () => {
      const error = await cancelledAfterFirstCallCameBack(options);

      expect(error).toBeInstanceOf(AiCreditsTrippedWithSalvage);
      expect(
        cardsIn((error as AiCreditsTrippedWithSalvage).salvagedDecks)
      ).toBe(holds);
    });
  }
);

describe('two jobs of one account on bought credits, one cancelled', () => {
  it('converts every chunk of the job that was not cancelled', async () => {
    const [cancelled, kept] = await Promise.all([
      cancelledAfterFirstCallCameBack({ isPaying: false, boughtCredits: true }),
      runCancellableConversion(
        { jobId: 'job-kept', cancelled: async () => false },
        () => convert({ isPaying: false, boughtCredits: true })
      ),
    ]);

    expect(cancelled).toBeInstanceOf(AiCreditsTrippedWithSalvage);
    expect(cardsIn(kept)).toBeGreaterThanOrEqual(FIRST_ROUND);
  });
});

describe('an 8-chunk document whose job is never cancelled', () => {
  it('sends the halves of every truncated chunk', async () => {
    await runCancellableConversion(
      { jobId: 'job-ws', cancelled: async () => false },
      () => convert({ isPaying: true })
    );

    expect(edge.state.started).toBe(FIRST_ROUND * 3);
  });
});
