import {
  CARD_MODEL_PROVIDER_IDS,
  type CardModelProviderId,
} from '../../src/lib/claude/providers/CardModelProvider';
import { RUBRIC, type Criterion, type RubricScores } from './judge';
import type { StructuralReport } from './structuralChecks';

export const FAILED_GENERATION_SCORE = 1;

export const BASELINE_PROVIDER: CardModelProviderId = 'anthropic';

export type FixtureJudgement =
  | { kind: 'scored'; scores: RubricScores; hallucinatedCards: number }
  | { kind: 'generation-failed' }
  | { kind: 'judge-failed'; reason: string }
  | { kind: 'skipped'; reason: 'cap' };

export interface FixtureResult {
  fixtureId: string;
  provider: CardModelProviderId;
  structure: StructuralReport;
  judgement: FixtureJudgement;
}

export type Verdict =
  | 'baseline'
  | 'parity-or-better'
  | 'below-parity'
  | 'incomplete'
  | 'no-baseline';

export interface ProviderSummary {
  provider: CardModelProviderId;
  fixtures: number;
  scoredFixtures: number;
  failedGenerations: number;
  judgeFailures: number;
  skippedByCap: number;
  meanByCriterion: RubricScores;
  overall: number;
  deltaVsBaseline: number | null;
  hallucinatedCards: number;
  cards: number;
  emptyFronts: number;
  duplicateCards: number;
  malformedCloze: number;
  verdict: Verdict;
}

function roundTo(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function scoresOf(judgement: FixtureJudgement): RubricScores | null {
  if (judgement.kind === 'scored') return judgement.scores;
  if (judgement.kind === 'generation-failed') {
    return Object.fromEntries(
      RUBRIC.map((criterion) => [criterion.key, FAILED_GENERATION_SCORE])
    ) as RubricScores;
  }
  return null;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function summarise(
  provider: CardModelProviderId,
  results: FixtureResult[]
): Omit<ProviderSummary, 'deltaVsBaseline' | 'verdict'> {
  const counted = results
    .map((result) => scoresOf(result.judgement))
    .filter((scores): scores is RubricScores => scores != null);
  const meanByCriterion = Object.fromEntries(
    RUBRIC.map((criterion) => [
      criterion.key,
      roundTo(mean(counted.map((scores) => scores[criterion.key])), 2),
    ])
  ) as Record<Criterion, number>;
  const perFixtureOverall = counted.map((scores) =>
    mean(RUBRIC.map((criterion) => scores[criterion.key]))
  );
  const total = (pick: (structure: StructuralReport) => number) =>
    results.reduce((sum, result) => sum + pick(result.structure), 0);
  return {
    provider,
    fixtures: results.length,
    scoredFixtures: results.filter((r) => r.judgement.kind === 'scored').length,
    failedGenerations: results.filter(
      (r) => r.judgement.kind === 'generation-failed'
    ).length,
    judgeFailures: results.filter((r) => r.judgement.kind === 'judge-failed')
      .length,
    skippedByCap: results.filter((r) => r.judgement.kind === 'skipped').length,
    meanByCriterion,
    overall: roundTo(mean(perFixtureOverall), 2),
    hallucinatedCards: results.reduce(
      (sum, r) =>
        sum +
        (r.judgement.kind === 'scored' ? r.judgement.hallucinatedCards : 0),
      0
    ),
    cards: total((s) => s.cardCount),
    emptyFronts: total((s) => s.emptyFronts),
    duplicateCards: total((s) => s.duplicateCards),
    malformedCloze: total((s) => s.malformedCloze),
  };
}

function verdictFor(
  summary: Omit<ProviderSummary, 'deltaVsBaseline' | 'verdict'>,
  baseline: Omit<ProviderSummary, 'deltaVsBaseline' | 'verdict'> | undefined
): Pick<ProviderSummary, 'deltaVsBaseline' | 'verdict'> {
  if (summary.provider === BASELINE_PROVIDER) {
    return { deltaVsBaseline: 0, verdict: 'baseline' };
  }
  if (baseline == null)
    return { deltaVsBaseline: null, verdict: 'no-baseline' };
  const counted = (s: typeof summary) => s.scoredFixtures + s.failedGenerations;
  if (counted(summary) === 0 || counted(baseline) === 0) {
    return { deltaVsBaseline: null, verdict: 'incomplete' };
  }
  const deltaVsBaseline = roundTo(summary.overall - baseline.overall, 2);
  const gaps = (s: typeof summary) => s.judgeFailures + s.skippedByCap;
  if (gaps(summary) > 0 || gaps(baseline) > 0) {
    return { deltaVsBaseline, verdict: 'incomplete' };
  }
  return {
    deltaVsBaseline,
    verdict: deltaVsBaseline >= 0 ? 'parity-or-better' : 'below-parity',
  };
}

export function aggregateResults(results: FixtureResult[]): ProviderSummary[] {
  const seen = new Set(results.map((result) => result.provider));
  const providers = CARD_MODEL_PROVIDER_IDS.filter((id) => seen.has(id));
  const summaries = providers.map((provider) =>
    summarise(
      provider,
      results.filter((result) => result.provider === provider)
    )
  );
  const baseline = summaries.find((s) => s.provider === BASELINE_PROVIDER);
  return summaries.map((summary) => ({
    ...summary,
    ...verdictFor(summary, baseline),
  }));
}
