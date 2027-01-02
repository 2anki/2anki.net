import fs from 'node:fs';
import path from 'node:path';

import {
  generateDeckInfoWithProvider,
  type DeckInfo,
} from '../../src/lib/claude/ClaudeService';
import {
  CARD_MODEL_PROVIDER_IDS,
  type CardModelProviderId,
} from '../../src/lib/claude/providers/CardModelProvider';
import { blindFixture, type RandomInt } from './blinding';
import { loadFixture, selectFixtures, type LoadedFixture } from './corpus';
import { estimateRun } from './estimate';
import type { Judge, JudgedCard } from './judge';
import {
  meterProvider,
  type MeteredProvider,
  type MeteredUsage,
  type QualityCheckProvider,
} from './meteredProvider';
import { PROVIDER_KEY_ENV } from './providers';
import type { Redactor } from './redact';
import {
  aggregateResults,
  type FixtureJudgement,
  type FixtureResult,
  type ProviderSummary,
} from './scoring';
import {
  MAX_GENERATIONS,
  SpendCapReachedError,
  createSpendLedger,
  type SpendCaps,
  type SpendLedger,
} from './spendLedger';
import {
  checkStructure,
  failedStructure,
  type StructuralReport,
} from './structuralChecks';

export interface RunOptions {
  dryRun: boolean;
  fixtureIds?: string[];
  providerIds?: CardModelProviderId[];
  caps: SpendCaps;
  outDir: string;
}

export interface RunDeps {
  env: NodeJS.ProcessEnv;
  providers: ReadonlyMap<CardModelProviderId, () => QualityCheckProvider>;
  createJudge: (ledger: SpendLedger) => Judge;
  random: RandomInt;
  log: (line: string) => void;
  redact: Redactor;
}

export interface SkippedProvider {
  provider: CardModelProviderId;
  reason: 'not selected' | 'not built' | 'no key';
}

export interface RunOutcome {
  exitCode: number;
  outDir: string;
  summaries: ProviderSummary[];
  skipped: SkippedProvider[];
  stoppedBy: string | null;
}

interface Generation {
  provider: CardModelProviderId;
  structure: StructuralReport;
  cards: JudgedCard[];
}

interface PlannedPair {
  provider: CardModelProviderId;
  generation: Generation | null;
}

type RunResult = FixtureResult & { label: string; notes: string };

const SKIPPED_BY_CAP: FixtureJudgement = { kind: 'skipped', reason: 'cap' };

const usd = (value: number) => `$${value.toFixed(2)}`;

function choosePlayers(
  options: RunOptions,
  deps: RunDeps
): { players: QualityCheckProvider[]; skipped: SkippedProvider[] } {
  const players: QualityCheckProvider[] = [];
  const skipped: SkippedProvider[] = [];
  for (const id of CARD_MODEL_PROVIDER_IDS) {
    const build = deps.providers.get(id);
    const keyName = PROVIDER_KEY_ENV.get(id) ?? '';
    if (options.providerIds != null && !options.providerIds.includes(id)) {
      skipped.push({ provider: id, reason: 'not selected' });
    } else if (build == null) {
      skipped.push({ provider: id, reason: 'not built' });
    } else if (options.dryRun || (deps.env[keyName] ?? '') !== '') {
      players.push(build());
    } else {
      skipped.push({ provider: id, reason: 'no key' });
    }
  }
  return { players, skipped };
}

function toJudgedCards(decks: DeckInfo[]): JudgedCard[] {
  return decks
    .flatMap((deck) => deck.cards)
    .map((card) => ({ front: card.name, back: card.back, cloze: card.cloze }));
}

export async function runQualityCheck(
  options: RunOptions,
  deps: RunDeps
): Promise<RunOutcome> {
  const log = (line: string) => deps.log(deps.redact(line));
  const writeJson = (relative: string, value: unknown) => {
    const target = path.join(options.outDir, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(
      target,
      deps.redact(`${JSON.stringify(value, null, 2)}\n`)
    );
  };

  const fixtures = selectFixtures(options.fixtureIds).map((fixture) =>
    loadFixture(fixture)
  );
  const { players, skipped } = choosePlayers(options, deps);
  for (const skip of skipped) log(`skip ${skip.provider}: ${skip.reason}`);
  const noRun = (reason: string): RunOutcome => {
    log(reason);
    return {
      exitCode: 1,
      outDir: options.outDir,
      summaries: [],
      skipped,
      stoppedBy: null,
    };
  };

  if (players.length === 0) return noRun('No provider to check.');
  if (!options.dryRun && (deps.env.ANTHROPIC_API_KEY ?? '') === '') {
    return noRun('The judge is Anthropic: set ANTHROPIC_API_KEY.');
  }
  const pairs = fixtures.length * players.length;
  if (pairs > MAX_GENERATIONS) {
    return noRun(
      `${pairs} fixture and provider pairs is over the limit of ${MAX_GENERATIONS}.`
    );
  }

  const ledger = createSpendLedger(options.caps);
  const judge = deps.createJudge(ledger);
  const estimate = estimateRun(
    fixtures,
    players.map((player) => ({ id: player.id, model: player.cardModel })),
    { id: judge.account, model: judge.model }
  );
  log(
    `Spend caps: ${usd(options.caps.perProviderUsd)} per provider (the judge counts as anthropic), ${usd(options.caps.totalUsd)} in total.`
  );
  log(
    `Estimate: ${estimate.generationCalls} card calls and ${estimate.judgeCalls} judge calls, about ${usd(estimate.typicalUsd)}; ${usd(estimate.worstCaseUsd)} if every call wrote its maximum.`
  );
  if (estimate.typicalUsd > options.caps.totalUsd) {
    return noRun('The estimate is over the total cap; nothing was sent.');
  }
  for (const [account, typicalUsd] of estimate.typicalUsdByAccount) {
    if (typicalUsd > options.caps.perProviderUsd) {
      return noRun(
        `The estimate for ${account} is over the per-provider cap; nothing was sent.`
      );
    }
  }

  const metered = players.map((player) => meterProvider(player, ledger));
  const generate = async (
    fixture: LoadedFixture,
    player: MeteredProvider
  ): Promise<Generation | null> => {
    if (ledger.stoppedBy() != null) return null;
    log(`cards: ${fixture.id} with ${player.provider.id}`);
    let generation: Generation;
    try {
      const decks = await generateDeckInfoWithProvider(
        player.provider,
        fixture.html,
        [],
        undefined,
        undefined,
        fixture.cardStyle,
        undefined,
        undefined,
        {}
      );
      generation = {
        provider: player.provider.id,
        structure: checkStructure(decks),
        cards: toJudgedCards(decks),
      };
    } catch (error) {
      const name = error instanceof Error ? error.name : 'UnknownError';
      generation = {
        provider: player.provider.id,
        structure: failedStructure(name),
        cards: [],
      };
    }
    if (ledger.stoppedBy() != null) {
      log('  skipped: cap');
      return null;
    }
    const { errorName } = generation.structure;
    if (errorName != null) log(`  failed: ${errorName}`);
    return generation;
  };
  const pairsByFixture = new Map<string, PlannedPair[]>();
  for (const fixture of fixtures) {
    const pairs: PlannedPair[] = [];
    for (const player of metered) {
      pairs.push({
        provider: player.provider.id,
        generation: await generate(fixture, player),
      });
    }
    pairsByFixture.set(fixture.id, pairs);
  }

  const labelKey: Record<string, Record<string, CardModelProviderId>> = {};
  const results: RunResult[] = [];
  for (const fixture of fixtures) {
    const pairs = pairsByFixture.get(fixture.id) ?? [];
    const generations: Generation[] = [];
    for (const pair of pairs) {
      if (pair.generation == null) {
        results.push({
          fixtureId: fixture.id,
          provider: pair.provider,
          label: '-',
          structure: failedStructure(SpendCapReachedError.name),
          judgement: SKIPPED_BY_CAP,
          notes: '',
        });
      } else {
        generations.push(pair.generation);
      }
    }
    if (generations.length === 0) continue;
    const { blinded, key } = blindFixture(
      generations.map((generation) => ({
        provider: generation.provider,
        output: generation,
      })),
      deps.random
    );
    labelKey[fixture.id] = key;
    writeJson(`blinded/${fixture.id}.json`, {
      fixture: fixture.id,
      kind: fixture.kind,
      outputs: blinded.map((entry) => ({
        label: entry.label,
        structure: entry.output.structure,
        cards: entry.output.cards,
      })),
    });
    for (const entry of blinded) {
      let judgement: FixtureJudgement = { kind: 'generation-failed' };
      let notes = '';
      if (entry.output.structure.generated) {
        log(`judge: ${fixture.id} output ${entry.label}`);
        try {
          const verdict = await judge.score({
            sourceHtml: fixture.html,
            cards: entry.output.cards,
          });
          judgement = {
            kind: 'scored',
            scores: verdict.scores,
            hallucinatedCards: verdict.hallucinatedCards,
          };
          notes = verdict.notes;
        } catch (error) {
          if (error instanceof SpendCapReachedError) {
            judgement = SKIPPED_BY_CAP;
          } else {
            const name = error instanceof Error ? error.name : 'UnknownError';
            log(`  judge failed: ${name}`);
            judgement = { kind: 'judge-failed', reason: name };
          }
        }
      }
      results.push({
        fixtureId: fixture.id,
        provider: entry.output.provider,
        label: entry.label,
        structure: entry.output.structure,
        judgement,
        notes,
      });
    }
  }
  writeJson('label-key.json', labelKey);

  const stoppedBy = ledger.stoppedBy()?.message ?? null;
  const summaries = aggregateResults(results);
  const usage: Record<string, MeteredUsage & { model: string }> = {};
  for (const player of metered) {
    usage[player.provider.id] = {
      model: player.provider.cardModel,
      ...player.usage(),
    };
  }
  writeJson('results.json', {
    dryRun: options.dryRun,
    judgeModel: judge.model,
    caps: options.caps,
    stoppedBy,
    skipped,
    spendUsd: {
      total: ledger.totalSpentUsd(),
      byAccount: Object.fromEntries(
        [...players.map((player) => player.id), judge.account].map((id) => [
          id,
          ledger.spentUsd(id),
        ])
      ),
    },
    usage,
    judgeUsage: { model: judge.model, ...judge.usage() },
    summaries,
    fixtures: results,
  });

  log('');
  log(pairTable(results, summaries));
  log('');
  log(summaryTable(summaries, usage));
  log('');
  log(`Judge: ${judge.model}. Spent ${usd(ledger.totalSpentUsd())}.`);
  if (stoppedBy != null) log(`Stopped early: ${stoppedBy}.`);
  log(`Results: ${options.outDir}`);
  return {
    exitCode: stoppedBy == null ? 0 : 2,
    outDir: options.outDir,
    summaries,
    skipped,
    stoppedBy,
  };
}

export function summaryTable(
  summaries: ProviderSummary[],
  usage: Record<string, MeteredUsage>
): string {
  const header = [
    'provider',
    'overall',
    'vs anthropic',
    'verdict',
    'cards',
    'failed',
    'dupes',
    'empty',
    'bad cloze',
    'skipped: cap',
    'cost',
  ];
  const rows = summaries.map((summary) => [
    summary.provider,
    summary.scoredFixtures + summary.failedGenerations === 0
      ? '-'
      : summary.overall.toFixed(2),
    summary.deltaVsBaseline == null ? '-' : summary.deltaVsBaseline.toFixed(2),
    summary.verdict,
    String(summary.cards),
    String(summary.failedGenerations),
    String(summary.duplicateCards),
    String(summary.emptyFronts),
    String(summary.malformedCloze),
    String(summary.skippedByCap),
    usd(usage[summary.provider]?.costUsd ?? 0),
  ]);
  return alignedTable(header, rows);
}

function pairCell(judgement: FixtureJudgement | undefined): string {
  if (judgement == null) return '-';
  if (judgement.kind === 'scored') {
    const scores = Object.values(judgement.scores);
    const overall =
      scores.reduce((total, score) => total + score, 0) / scores.length;
    return overall.toFixed(2);
  }
  if (judgement.kind === 'generation-failed') return 'failed';
  if (judgement.kind === 'judge-failed') return 'judge failed';
  return 'skipped: cap';
}

export function pairTable(
  results: FixtureResult[],
  summaries: ProviderSummary[]
): string {
  const providers = summaries.map((summary) => summary.provider);
  const fixtureIds = [...new Set(results.map((result) => result.fixtureId))];
  const rows = fixtureIds.map((fixtureId) => [
    fixtureId,
    ...providers.map((provider) =>
      pairCell(
        results.find(
          (result) =>
            result.fixtureId === fixtureId && result.provider === provider
        )?.judgement
      )
    ),
  ]);
  return alignedTable(['fixture', ...providers], rows);
}

function alignedTable(header: string[], rows: string[][]): string {
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column].length))
  );
  return [header, ...rows]
    .map((row) =>
      row
        .map((cell, column) => cell.padEnd(widths[column]))
        .join('  ')
        .trimEnd()
    )
    .join('\n');
}
