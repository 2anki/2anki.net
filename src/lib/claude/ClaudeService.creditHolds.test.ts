import { vi } from 'vitest';

// The real conversion path, chunk fan-out and spend guard included, with the
// Anthropic SDK, the database readers and the events sink faked at the edge.
const edge = vi.hoisted(() => {
  const events: {
    name: string;
    user_id: number | null;
    props: Record<string, unknown>;
  }[] = [];
  const state = {
    purchasedCredits: 250,
    gift: null as null | { id: number; credits: number },
    running: 0,
    mostAtOnce: 0,
    outputTokens: 10_000,
    boughtReads: 0,
    failingBoughtReads: [] as number[],
  };
  const charged = (filter: (props: Record<string, unknown>) => boolean) =>
    events
      .filter((event) => event.name === 'ai_usage_recorded')
      .map((event) => event.props)
      .filter(filter)
      .reduce((sum, props) => sum + Number(props.cost_usd), 0);
  return { events, state, charged };
});

vi.mock('@anthropic-ai/sdk', async () => {
  const actual =
    await vi.importActual<typeof import('@anthropic-ai/sdk')>(
      '@anthropic-ai/sdk'
    );
  let call = 0;
  const stream = (params: unknown) => {
    const marker = /SECTION-(\d+)-(\d+)/.exec(JSON.stringify(params));
    const section =
      marker == null ? null : Number(marker[1]) * 1000 + Number(marker[2]);
    edge.state.running += 1;
    edge.state.mostAtOnce = Math.max(edge.state.mostAtOnce, edge.state.running);
    const index = call++;
    const message = new Promise((resolve) => setTimeout(resolve, 3)).then(
      () => {
        edge.state.running -= 1;
        return {
          id: `msg_${index}`,
          content: [
            {
              type: 'text',
              text: JSON.stringify([
                {
                  deck: 'D',
                  cards: [
                    {
                      q:
                        section == null
                          ? `Front ${index}`
                          : `Section ${section}`,
                      a: `Back ${index}`,
                    },
                  ],
                },
              ]),
            },
          ],
          stop_reason: 'end_turn',
          usage: { input_tokens: 1000, output_tokens: edge.state.outputTokens },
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
    sumActiveCredits: async () => edge.state.purchasedCredits,
    sumActivePurchasedCredits: async () => {
      edge.state.boughtReads += 1;
      if (edge.state.failingBoughtReads.includes(edge.state.boughtReads)) {
        throw new Error('the balance read failed');
      }
      return edge.state.purchasedCredits;
    },
    activeGrantWindow: async () => ({
      windowStart: new Date('2026-11-20T00:00:00.000Z'),
      windowEnd: new Date('2027-02-18T00:00:00.000Z'),
    }),
    activeGrantsLeft: async () => [
      {
        id: 1,
        expiresAt: new Date('2027-02-18T00:00:00.000Z'),
        creditsLeft: edge.state.purchasedCredits,
      },
    ],
    userCostSince: async () =>
      edge.charged((p) => p.billable !== false && p.gift_id == null),
    userCostSplitSince: async () => ({
      costUsd: edge.charged((p) => p.billable !== false && p.gift_id == null),
      boughtCredits: 0,
    }),
  }),
}));

vi.mock('../../data_layer/createAiGiftReaders', () => ({
  createAiGiftReaders: () => ({
    isEnabled: async () => true,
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
    giftCostSince: async (giftId: number) =>
      edge.charged((p) => p.gift_id === giftId),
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
    record: (event: {
      name: string;
      user_id: number | null;
      props: Record<string, unknown>;
    }) => edge.events.push(event),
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
import { resetAiSpendClaims, takeCreditPaidStop } from './aiSpendGuard';
import { resetInflightReservations } from './aiCredits/inflightReservations';

const USER = 41;

function documentOfLength(target: number): string {
  const unit = `<details><summary>Q</summary>${'x'.repeat(180)}</details>`;
  return unit.repeat(Math.ceil(target / unit.length));
}

const EIGHT_CHUNKS = documentOfLength(CHUNK_SIZE * 7.25);
const SIXTEEN_CHUNKS = documentOfLength(CHUNK_SIZE * 15.5);
const SIX_CHUNKS = documentOfLength(CHUNK_SIZE * 5.75);

function convert(html: string, options: Record<string, unknown>) {
  return generateDeckInfo(
    html,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { isPaying: false, userId: USER, ...options }
  );
}

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  edge.events.length = 0;
  edge.state.running = 0;
  edge.state.mostAtOnce = 0;
  edge.state.purchasedCredits = 250;
  edge.state.gift = null;
  edge.state.outputTokens = 10_000;
  edge.state.boughtReads = 0;
  edge.state.failingBoughtReads = [];
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => vi.restoreAllMocks());

function chunkCalls(): number {
  return edge.events.filter((event) => event.name === 'ai_usage_recorded')
    .length;
}

describe('a long document on credits with no plan', () => {
  it('converts every chunk of an 8-chunk document on a 250-credit pack, at most 5 calls at once', async () => {
    expect(chunkHtmlByDetails(EIGHT_CHUNKS)).toHaveLength(8);
    const decks = await convert(EIGHT_CHUNKS, {
      boughtCredits: true,
    });

    const cards = decks.reduce((sum, deck) => sum + deck.cards.length, 0);
    expect(chunkCalls()).toBe(8);
    expect(cards).toBe(8);
    expect(edge.state.mostAtOnce).toBe(5);
  });

  it('converts a 16-chunk document on 100 gift credits two calls at a time, as far as the credits truly go', async () => {
    edge.state.purchasedCredits = 0;
    edge.state.gift = { id: 9, credits: 100 };

    expect(chunkHtmlByDetails(SIXTEEN_CHUNKS)).toHaveLength(16);
    const error = await convert(SIXTEEN_CHUNKS, {
      aiGift: 'only',
    }).catch((caught: unknown) => caught);

    const giftSpentCredits = edge.charged((p) => p.gift_id === 9) / 0.01;
    expect(error).toBeInstanceOf(AiCreditsTrippedWithSalvage);
    expect(edge.state.mostAtOnce).toBe(2);
    expect(giftSpentCredits).toBeGreaterThanOrEqual(100);
    expect(chunkCalls()).toBeGreaterThanOrEqual(7);
    expect(
      (error as AiCreditsTrippedWithSalvage).salvagedDecks.reduce(
        (sum, deck) => sum + deck.cards.length,
        0
      )
    ).toBe(chunkCalls());
  });

  it('converts all 6 chunks on 30 gift credits and a full pack, the gift first', async () => {
    edge.state.gift = { id: 9, credits: 30 };

    expect(chunkHtmlByDetails(SIX_CHUNKS)).toHaveLength(6);
    const decks = await convert(SIX_CHUNKS, {
      aiGift: 'only',
      boughtCredits: true,
    });

    const usage = edge.events.filter((e) => e.name === 'ai_usage_recorded');
    expect(decks.reduce((sum, deck) => sum + deck.cards.length, 0)).toBe(6);
    expect(usage[0].props).toMatchObject({ gift_id: 9 });
    expect(usage.some((e) => e.props.paid_with === 'bought_credits')).toBe(
      true
    );
  });

  describe('a balance read that fails part-way through a 17-chunk document', () => {
    // Each chunk opens with its own marker, so the deck shows which chunks
    // were converted.
    function markedDocument(chunks: number): string {
      const units = Array.from({ length: chunks }, (_, i) =>
        Array.from(
          { length: Math.floor(CHUNK_SIZE / 235) },
          (__, j) =>
            `<details><summary>SECTION-${i}-${j}</summary>${'x'.repeat(180)}</details>`
        ).join('')
      );
      return units.join('');
    }

    function convertedSections(
      decks: { cards: { name: string }[] }[]
    ): number[] {
      return decks
        .flatMap((deck) => deck.cards.map((card) => card.name))
        .map((name) => Number(/Section (\d+)/.exec(name)?.[1]))
        .sort((a, b) => a - b);
    }

    const sectionOf = (match: RegExpExecArray | null) =>
      match == null ? NaN : Number(match[1]) * 1000 + Number(match[2]);

    const firstSections = (html: string) =>
      chunkHtmlByDetails(html).map((chunk) =>
        sectionOf(/SECTION-(\d+)-(\d+)/.exec(chunk))
      );

    it('converts as far as the credits go when one read fails, keeping the start of the document', async () => {
      edge.state.failingBoughtReads = [4];
      const html = markedDocument(17);
      const chunks = firstSections(html);
      expect(chunks).toHaveLength(17);

      const error = await convert(html, { boughtCredits: true }).catch(
        (caught: unknown) => caught
      );

      const decks = (error as AiCreditsTrippedWithSalvage).salvagedDecks;
      expect(convertedSections(decks)).toEqual(chunks.slice(0, 14));
      expect(takeCreditPaidStop(USER)).toBeNull();
    });

    it('stops at a second failed read in a row, the deck holding a prefix of the document', async () => {
      edge.state.failingBoughtReads = [4, 5];
      const html = markedDocument(17);
      const chunks = firstSections(html);

      const error = await convert(html, { boughtCredits: true }).catch(
        (caught: unknown) => caught
      );

      const sections = convertedSections(
        (error as AiCreditsTrippedWithSalvage).salvagedDecks
      );
      expect(sections.length).toBeGreaterThan(0);
      expect(sections).toEqual(chunks.slice(0, sections.length));
      expect(takeCreditPaidStop(USER)).toBe('stopped');
    });
  });
});
