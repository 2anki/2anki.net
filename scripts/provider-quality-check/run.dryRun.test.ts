import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  CARD_MODEL_PROVIDER_IDS,
  type CardModelProviderId,
  type ChunkCardsRequest,
} from '../../src/lib/claude/providers/CardModelProvider';
import { createStubJudge } from './judge';
import { createRedactor } from './redact';
import { runQualityCheck, type RunDeps } from './run';
import { createStubCardModelProvider } from './stubProviders';

const stubProviders = new Map(
  CARD_MODEL_PROVIDER_IDS.map((id) => [
    id,
    () => createStubCardModelProvider(id),
  ])
);

const caps = { perProviderUsd: 2, totalUsd: 5 };

function deps(overrides: Partial<RunDeps> = {}): RunDeps & { lines: string[] } {
  const lines: string[] = [];
  return {
    env: {},
    providers: stubProviders,
    createJudge: createStubJudge,
    random: () => 0,
    log: (line) => lines.push(line),
    redact: (text) => text,
    lines,
    ...overrides,
  };
}

const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

let outDir: string;

beforeEach(() => {
  outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pqc-test-'));
});

afterEach(() => {
  fs.rmSync(outDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('runQualityCheck dry run', () => {
  it('runs every fixture through every provider and the judge', async () => {
    const run = deps();

    const outcome = await runQualityCheck(
      { dryRun: true, fixtureIds: ['table', 'cloze-facts'], caps, outDir },
      run
    );

    expect(outcome.exitCode).toBe(0);
    expect(outcome.summaries.map((s) => [s.provider, s.fixtures])).toEqual([
      ['anthropic', 2],
      ['openai', 2],
      ['gemini', 2],
      ['mistral', 2],
    ]);
    const mistral = outcome.summaries.find((s) => s.provider === 'mistral');
    expect(mistral?.malformedCloze).toBeGreaterThan(0);
    expect(run.lines[0]).toBe(
      'Spend caps: $2.00 per provider (the judge counts as anthropic), $5.00 in total.'
    );
    expect(run.lines[1]).toMatch(/^Estimate: 8 card calls and 8 judge calls/);
    expect(run.lines.join('\n')).toMatch(/provider\s+overall\s+vs anthropic/);
  });

  it('writes blinded outputs with no provider names and the key in its own file', async () => {
    await runQualityCheck(
      { dryRun: true, fixtureIds: ['vocabulary'], caps, outDir },
      deps()
    );

    const blinded = fs.readFileSync(
      path.join(outDir, 'blinded', 'vocabulary.json'),
      'utf8'
    );
    expect(blinded).not.toMatch(/anthropic|openai|gemini|mistral/i);
    expect(readJson(path.join(outDir, 'label-key.json'))).toEqual({
      vocabulary: { A: 'openai', B: 'gemini', C: 'mistral', D: 'anthropic' },
    });
    const results = readJson(path.join(outDir, 'results.json'));
    expect(results).toMatchObject({ dryRun: true, judgeModel: 'stub-judge' });
    expect(results.usage.openai).toMatchObject({
      model: 'stub-openai',
      calls: 1,
    });
  });

  it('records no AI usage line or analytics event', async () => {
    const info = vi.spyOn(console, 'info');

    await runQualityCheck(
      { dryRun: true, fixtureIds: ['plain-notes'], caps, outDir },
      deps()
    );

    const usageLines = info.mock.calls.filter((call) =>
      String(call[0]).includes('[claude-usage]')
    );
    const results = readJson(path.join(outDir, 'results.json'));
    expect(results.usage.anthropic.inputTokens).toBeGreaterThan(0);
    expect(usageLines).toEqual([]);
  });

  it('stops before a call that could pass the per-provider cap', async () => {
    const calls: CardModelProviderId[] = [];
    const counting = new Map(
      CARD_MODEL_PROVIDER_IDS.map((id) => [
        id,
        () => {
          const stub = createStubCardModelProvider(id);
          return {
            ...stub,
            writeChunkCards: (request: ChunkCardsRequest) => {
              calls.push(id);
              return stub.writeChunkCards(request);
            },
          };
        },
      ])
    );

    const outcome = await runQualityCheck(
      {
        dryRun: true,
        fixtureIds: ['table'],
        caps: { perProviderUsd: 0.3, totalUsd: 0.5 },
        outDir,
      },
      deps({ providers: counting })
    );

    expect(calls).toEqual([]);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.stoppedBy).toMatch(/anthropic past its \$0\.30 cap/);
  });
});

describe('runQualityCheck with real providers', () => {
  it('skips a provider without a key or a build, and needs the judge key', async () => {
    const run = deps({
      env: { OPENAI_API_KEY: 'fake-openai-value' },
      providers: new Map([
        ['anthropic', () => createStubCardModelProvider('anthropic')],
        ['openai', () => createStubCardModelProvider('openai')],
      ]),
    });

    const outcome = await runQualityCheck(
      { dryRun: false, fixtureIds: ['table'], caps, outDir },
      run
    );

    expect(outcome.skipped).toEqual([
      { provider: 'anthropic', reason: 'no key' },
      { provider: 'gemini', reason: 'not built' },
      { provider: 'mistral', reason: 'not built' },
    ]);
    expect(outcome.exitCode).toBe(1);
    expect(run.lines).toContain(
      'The judge is Anthropic: set ANTHROPIC_API_KEY.'
    );
    expect(fs.readdirSync(outDir)).toEqual([]);
  });

  it('never writes a key value into its output or its log', async () => {
    const key = 'fake-anthropic-value-that-must-not-leak';
    const run = deps({
      env: { ANTHROPIC_API_KEY: key },
      providers: new Map([
        ['anthropic', () => createStubCardModelProvider('anthropic')],
      ]),
      createJudge: (ledger) => ({
        ...createStubJudge(ledger),
        score: () => {
          const error = new Error('refused');
          error.name = `KeyError ${key}`;
          return Promise.reject(error);
        },
      }),
      redact: createRedactor({ ANTHROPIC_API_KEY: key }),
    });

    await runQualityCheck(
      { dryRun: false, fixtureIds: ['table'], caps, outDir },
      run
    );

    const written = fs.readFileSync(path.join(outDir, 'results.json'), 'utf8');
    expect(written).toContain('KeyError [redacted]');
    expect(written).not.toContain(key);
    expect(run.lines).toContain('  judge failed: KeyError [redacted]');
    expect(run.lines.join('\n')).not.toContain(key);
  });
});
