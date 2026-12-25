import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/createAiCreditReaders', async () => {
  const edge = await import('../../test/fakes/aiBudgetEdge');
  const readers = edge.fakeAiCreditReadersModule().createAiCreditReaders();
  const getPlanInputs = readers.getPlanInputs;
  readers.getPlanInputs = async (userId, now) => {
    const inputs = await getPlanInputs(userId, now);
    if (edge.aiBudgetEdge.balanceReads > 1) {
      edge.spendEveryCredit();
    }
    return inputs;
  };
  return { createAiCreditReaders: () => readers };
});

vi.mock('../../data_layer/createAnonymousPassCreditReaders', async () => {
  const edge = await import('../../test/fakes/aiBudgetEdge');
  const readers = edge
    .fakeAnonymousPassCreditReadersModule()
    .createAnonymousPassCreditReaders();
  const getPass = readers.getPass;
  readers.getPass = async (anonymousPassId) => {
    const pass = await getPass(anonymousPassId);
    if (edge.aiBudgetEdge.balanceReads > 1) {
      edge.spendEveryCredit();
    }
    return pass;
  };
  return { createAnonymousPassCreditReaders: () => readers };
});

vi.mock('../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../services/events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import { generateDeckInfo } from './ClaudeService';
import { AiCreditsExhaustedError } from './aiSpendGuard';
import { generateDeckInfoFromPdfImages } from './generateDeckInfoFromPdfImages';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';

const anthropicRequests: string[] = [];
let pdfBaseDir: string;

function convertLeavesFor(userId: number) {
  return generateDeckInfo(
    '<h1>Leaves</h1><p>A leaf turns light, water and carbon dioxide into sugar.</p>',
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { userId }
  );
}

function convertPdfPagesFor(anonymousPassId: number) {
  return generateDeckInfoFromPdfImages(
    '<html><body><img src="pdf-wire/page-1.png"/></body></html>',
    { mediaBaseDir: pdfBaseDir },
    undefined,
    undefined,
    null,
    undefined,
    anonymousPassId
  );
}

describe('the per-chunk budget guard', () => {
  beforeAll(() => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-wire';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        anthropicRequests.push(String(input));
        throw new TypeError('the per-chunk guard let a request through');
      })
    );
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    pdfBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-chunk-'));
    fs.mkdirSync(path.join(pdfBaseDir, 'pdf-wire'));
    fs.writeFileSync(
      path.join(pdfBaseDir, 'pdf-wire', 'page-1.png'),
      Buffer.from('fake page bytes')
    );
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    anthropicRequests.length = 0;
  });

  afterAll(() => {
    fs.rmSync(pdfBaseDir, { recursive: true, force: true });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    { name: 'conversion', run: () => convertLeavesFor(41) },
    { name: 'PDF page vision', run: () => convertPdfPagesFor(7) },
  ])(
    '$name stops before the chunk call when credits run out after the up-front check',
    async ({ run }) => {
      await expect(run()).rejects.toBeInstanceOf(AiCreditsExhaustedError);

      expect(anthropicRequests).toEqual([]);
    }
  );
});
