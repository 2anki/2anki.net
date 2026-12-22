import { vi } from 'vitest';

// The real conversion path, chunk fan-out and spend guard included, for a plan
// subscriber and an anonymous pass holder, with the Anthropic SDK, the
// database readers and the events sink faked at the edge.
const edge = vi.hoisted(() => {
  const events: { name: string; props: Record<string, unknown> }[] = [];
  const state = {
    running: 0,
    mostAtOnce: 0,
    priorSpendUsd: 0,
    outputTokens: 3000,
    failCalls: false,
    callMs: 3,
  };
  const charged = () =>
    events
      .filter((event) => event.name === 'ai_usage_recorded')
      .reduce((sum, event) => sum + Number(event.props.cost_usd), 0);
  return { events, state, charged };
});

const NOW = new Date('2026-12-15T12:00:00.000Z');

vi.mock('@anthropic-ai/sdk', async () => {
  const actual =
    await vi.importActual<typeof import('@anthropic-ai/sdk')>(
      '@anthropic-ai/sdk'
    );
  let call = 0;
  const stream = () => {
    edge.state.running += 1;
    edge.state.mostAtOnce = Math.max(edge.state.mostAtOnce, edge.state.running);
    const index = call++;
    const message = new Promise((resolve) =>
      setTimeout(resolve, edge.state.callMs)
    ).then(() => {
      edge.state.running -= 1;
      if (edge.state.failCalls) {
        throw new Error('the model is unavailable');
      }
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
        stop_reason: 'end_turn',
        usage: { input_tokens: 1000, output_tokens: edge.state.outputTokens },
      };
    });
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
      subscriptions: [
        {
          periodStart: new Date('2026-12-01T00:00:00.000Z'),
          periodEnd: new Date('2027-01-01T00:00:00.000Z'),
          unitAmount: 799,
        },
      ],
      patreon: false,
      ankifyAccess: false,
    }),
    sumActiveCredits: async () => 0,
    sumActivePurchasedCredits: async () => 0,
    activeGrantWindow: async () => null,
    activeGrantsLeft: async () => [],
    userCostSince: async () => edge.state.priorSpendUsd + edge.charged(),
    userCostSplitSince: async () => ({
      costUsd: edge.state.priorSpendUsd + edge.charged(),
      boughtCredits: 0,
    }),
  }),
}));

vi.mock('../../data_layer/createAnonymousPassCreditReaders', () => ({
  createAnonymousPassCreditReaders: () => ({
    getPass: async () => ({
      kind: '24h',
      expiresAt: new Date('2026-12-16T00:00:00.000Z'),
    }),
    passCostSince: async () => edge.state.priorSpendUsd + edge.charged(),
  }),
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
  type DeckInfo,
} from './ClaudeService';
import { CREDIT_HOLD_WAIT_MAX_MS, resetAiSpendClaims } from './aiSpendGuard';
import {
  reservedCreditsFor,
  reservedCreditsForPass,
  resetInflightReservations,
} from './aiCredits/inflightReservations';

const USER = 41;
const PASS = 7;
const PLAN_CREDITS = 300;
const PASS_CREDITS = 300;
const CREDIT_USD = 0.01;

const ELEVEN_CHUNKS =
  `<p>${'The heart has four chambers. '.repeat(10)}</p>`.repeat(
    Math.ceil((CHUNK_SIZE * 10.3) / 290)
  );

const THIRTY_TWO_CHUNKS =
  `<p>${'The heart has four chambers. '.repeat(10)}</p>`.repeat(
    Math.ceil((CHUNK_SIZE * 30.3) / 290)
  );

type Payer = 'plan' | 'pass';

function subjectOf(payer: Payer): Record<string, unknown> {
  return payer === 'plan'
    ? { isPaying: true, userId: USER }
    : { isPaying: true, anonymousPassId: PASS };
}

function startWith(payer: Payer, creditsLeft: number): void {
  const allowance = payer === 'plan' ? PLAN_CREDITS : PASS_CREDITS;
  edge.state.priorSpendUsd = (allowance - creditsLeft) * CREDIT_USD;
}

interface Outcome {
  tripped: boolean;
  cards: number;
}

async function convert(
  payer: Payer,
  comprehensive: boolean,
  html: string = ELEVEN_CHUNKS
): Promise<Outcome> {
  const cardsIn = (decks: DeckInfo[]) =>
    decks.reduce((sum, deck) => sum + deck.cards.length, 0);
  try {
    const decks = await generateDeckInfo(
      html,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { ...subjectOf(payer), comprehensive }
    );
    return { tripped: false, cards: cardsIn(decks) };
  } catch (error) {
    if (error instanceof AiCreditsTrippedWithSalvage) {
      return { tripped: true, cards: cardsIn(error.salvagedDecks) };
    }
    throw error;
  }
}

function chunkCalls(): number {
  return edge.events.filter((event) => event.name === 'ai_usage_recorded')
    .length;
}

function spentCredits(): number {
  return edge.charged() / CREDIT_USD;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  resetAiSpendClaims();
  resetInflightReservations();
  edge.events.length = 0;
  edge.state.running = 0;
  edge.state.mostAtOnce = 0;
  edge.state.outputTokens = 3000;
  edge.state.failCalls = false;
  edge.state.callMs = 3;
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a long document for a paying account with few credits left', () => {
  it('cuts the document into eleven chunks', () => {
    expect(chunkHtmlByDetails(ELEVEN_CHUNKS)).toHaveLength(11);
  });

  describe.each<[Payer, boolean]>([
    ['plan', false],
    ['plan', true],
    ['pass', false],
    ['pass', true],
  ])('%s, comprehensive %s', (payer, comprehensive) => {
    it('converts every chunk when 40 credits cover the document, waiting for holds instead of stopping', async () => {
      startWith(payer, 40);
      edge.state.outputTokens = 500;

      const outcome = await convert(payer, comprehensive);

      expect(outcome.tripped).toBe(false);
      expect(spentCredits()).toBeLessThan(40);
      expect(chunkCalls()).toBeGreaterThanOrEqual(11);
      expect(edge.state.mostAtOnce).toBeLessThanOrEqual(4);
      expect(reservedCreditsFor(USER)).toBe(0);
      expect(reservedCreditsForPass(PASS)).toBe(0);
    });

    it('stops only once the 20 credits left are truly spent, keeping every card made', async () => {
      startWith(payer, 20);

      const outcome = await convert(payer, comprehensive);

      expect(outcome.tripped).toBe(true);
      expect(spentCredits()).toBeGreaterThanOrEqual(19.5);
      expect(outcome.cards).toBe(chunkCalls());
      expect(reservedCreditsFor(USER)).toBe(0);
      expect(reservedCreditsForPass(PASS)).toBe(0);
    });
  });

  it('keeps chunks waiting past five minutes in line while calls keep finishing, since they are parts of a document', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    startWith('plan', 40);
    edge.state.outputTokens = 500;
    edge.state.callMs = 3 * 60 * 1000;
    const startedAt = Date.now();

    let settled = false;
    const converting = convert('plan', false).finally(() => {
      settled = true;
    });
    while (!settled) {
      await vi.advanceTimersByTimeAsync(10 * 1000);
    }
    const outcome = await converting;

    expect(Date.now() - startedAt).toBeGreaterThan(CREDIT_HOLD_WAIT_MAX_MS);
    expect(outcome.tripped).toBe(false);
    expect(chunkCalls()).toBe(11);
    expect(reservedCreditsFor(USER)).toBe(0);
  });

  it('does not wait forever when every call fails: the document fails and every hold is released', async () => {
    startWith('plan', 40);
    edge.state.failCalls = true;

    await expect(convert('plan', false)).rejects.toBeInstanceOf(Error);

    expect(reservedCreditsFor(USER)).toBe(0);
    expect(edge.state.running).toBe(0);
  });
});

describe('a long document for a paying account with its whole allowance left', () => {
  it('cuts the document into 32 chunks, more than the 30 holds 300 credits cover at once', () => {
    expect(chunkHtmlByDetails(THIRTY_TWO_CHUNKS)).toHaveLength(32);
  });

  it.each<Payer>(['plan', 'pass'])(
    'converts every chunk for a %s whose first 30 calls are all still running, waiting for a hold instead of stopping',
    async (payer) => {
      startWith(payer, 300);
      edge.state.outputTokens = 500;

      const outcome = await convert(payer, false, THIRTY_TWO_CHUNKS);

      expect(outcome.tripped).toBe(false);
      expect(chunkCalls()).toBe(32);
      expect(reservedCreditsFor(USER)).toBe(0);
      expect(reservedCreditsForPass(PASS)).toBe(0);
    }
  );
});
