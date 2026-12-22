import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';

const edge = vi.hoisted(() => {
  const events: { name: string; props: Record<string, unknown> }[] = [];
  const state = { calls: 0, running: 0 };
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
  const stream = () => {
    edge.state.calls += 1;
    edge.state.running += 1;
    const message = new Promise((resolve) => setTimeout(resolve, 3)).then(
      () => {
        edge.state.running -= 1;
        throw new Error('529 overloaded');
      }
    );
    message.catch(() => undefined);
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
    userCostSince: async () => edge.charged(),
    userCostSplitSince: async () => ({
      costUsd: edge.charged(),
      boughtCredits: 0,
    }),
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
  CHUNK_SIZE,
  chunkHtmlByDetails,
  generateDeckInfo,
} from './ClaudeService';
import { resetAiSpendClaims } from './aiSpendGuard';
import {
  reservedCreditsFor,
  resetInflightReservations,
} from './aiCredits/inflightReservations';

const USER = 41;
const PDF_PAGES = 64;

const SIXTY_CHUNKS =
  `<p>${'The heart has four chambers. '.repeat(10)}</p>`.repeat(
    Math.ceil((CHUNK_SIZE * 60.3) / 290)
  );

function convert(
  html: string,
  extra: Record<string, unknown> = {}
): Promise<unknown> {
  return generateDeckInfo(
    html,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { isPaying: true, userId: USER, comprehensive: true, ...extra }
  );
}

let pageDir: string;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  resetAiSpendClaims();
  resetInflightReservations();
  edge.events.length = 0;
  edge.state.calls = 0;
  edge.state.running = 0;
  pageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-outage-pages-'));
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  fs.rmSync(pageDir, { recursive: true, force: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a comprehensive document on a 300-credit plan while every Claude call fails', () => {
  it('cuts the document into well over 30 chunks', () => {
    expect(chunkHtmlByDetails(SIXTY_CHUNKS).length).toBeGreaterThan(50);
  });

  it('stops after 30 chunk calls, four at a time, and releases every hold', async () => {
    await expect(convert(SIXTY_CHUNKS)).rejects.toBeInstanceOf(Error);

    expect(edge.state.calls).toBe(30);
    expect(edge.state.running).toBe(0);
    expect(reservedCreditsFor(USER)).toBe(0);
  });
});

describe('a scanned PDF on a 300-credit plan while every page vision call fails', () => {
  function writePages(): string {
    const images: string[] = [];
    for (let page = 1; page <= PDF_PAGES; page += 1) {
      const name = `page-${page}.png`;
      fs.writeFileSync(path.join(pageDir, name), Buffer.from([page]));
      images.push(`<img src="${name}">`);
    }
    return images.join('\n');
  }

  it('stops after 30 page calls of 64 pages and releases every hold', async () => {
    const html = writePages();

    await expect(
      convert(html, { pdfImageFallback: { mediaBaseDir: pageDir } })
    ).rejects.toBeInstanceOf(Error);

    expect(edge.state.calls).toBe(30);
    expect(edge.state.running).toBe(0);
    expect(reservedCreditsFor(USER)).toBe(0);
  });
});
