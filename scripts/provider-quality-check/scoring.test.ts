import type { CardModelProviderId } from '../../src/lib/claude/providers/CardModelProvider';
import type { RubricScores } from './judge';
import {
  aggregateResults,
  type FixtureJudgement,
  type FixtureResult,
} from './scoring';
import { checkStructure, failedStructure } from './structuralChecks';

function uniform(score: number): RubricScores {
  return {
    correctness: score,
    coverage: score,
    atomicity: score,
    frontClarity: score,
    noHallucination: score,
    cardShape: score,
  };
}

function result(
  provider: CardModelProviderId,
  fixtureId: string,
  judgement: FixtureJudgement
): FixtureResult {
  const structure =
    judgement.kind === 'generation-failed'
      ? failedStructure('Error')
      : checkStructure([]);
  return { provider, fixtureId, structure, judgement };
}

const scored = (score: number, hallucinatedCards = 0): FixtureJudgement => ({
  kind: 'scored',
  scores: uniform(score),
  hallucinatedCards,
});

describe('aggregateResults', () => {
  it('averages each criterion and the overall score per provider', () => {
    const [anthropic] = aggregateResults([
      result('anthropic', 'one', scored(4)),
      result('anthropic', 'two', {
        kind: 'scored',
        scores: { ...uniform(5), coverage: 3 },
        hallucinatedCards: 2,
      }),
    ]);

    expect(anthropic).toMatchObject({
      provider: 'anthropic',
      fixtures: 2,
      scoredFixtures: 2,
      overall: 4.33,
      hallucinatedCards: 2,
      verdict: 'baseline',
      deltaVsBaseline: 0,
    });
    expect(anthropic.meanByCriterion).toEqual({
      correctness: 4.5,
      coverage: 3.5,
      atomicity: 4.5,
      frontClarity: 4.5,
      noHallucination: 4.5,
      cardShape: 4.5,
    });
  });

  it('calls a provider at or above the Anthropic score parity or better', () => {
    const summaries = aggregateResults([
      result('openai', 'one', scored(4)),
      result('anthropic', 'one', scored(4)),
    ]);

    expect(
      summaries.map((s) => [s.provider, s.verdict, s.deltaVsBaseline])
    ).toEqual([
      ['anthropic', 'baseline', 0],
      ['openai', 'parity-or-better', 0],
    ]);
  });

  it('calls a lower score below parity', () => {
    const openai = aggregateResults([
      result('anthropic', 'one', scored(5)),
      result('openai', 'one', scored(4)),
    ]).find((s) => s.provider === 'openai');

    expect(openai).toMatchObject({
      verdict: 'below-parity',
      deltaVsBaseline: -1,
    });
  });

  it('scores a failed generation at the floor, so failing never helps', () => {
    const openai = aggregateResults([
      result('anthropic', 'one', scored(3)),
      result('anthropic', 'two', scored(3)),
      result('openai', 'one', scored(5)),
      result('openai', 'two', { kind: 'generation-failed' }),
    ]).find((s) => s.provider === 'openai');

    expect(openai).toMatchObject({
      failedGenerations: 1,
      overall: 3,
      verdict: 'parity-or-better',
    });
  });

  it('leaves a judge failure out of the mean and marks the verdict incomplete', () => {
    const openai = aggregateResults([
      result('anthropic', 'one', scored(3)),
      result('openai', 'one', scored(5)),
      result('openai', 'two', {
        kind: 'judge-failed',
        reason: 'JudgeReplyError',
      }),
    ]).find((s) => s.provider === 'openai');

    expect(openai).toMatchObject({
      judgeFailures: 1,
      overall: 5,
      verdict: 'incomplete',
    });
  });

  it('leaves a pair the cap skipped out of the mean and marks the verdict incomplete', () => {
    const summaries = aggregateResults([
      result('anthropic', 'one', scored(3)),
      result('anthropic', 'two', { kind: 'skipped', reason: 'cap' }),
      result('openai', 'one', scored(4)),
    ]);

    expect(
      summaries.map((s) => [s.provider, s.skippedByCap, s.overall, s.verdict])
    ).toEqual([
      ['anthropic', 1, 3, 'baseline'],
      ['openai', 0, 4, 'incomplete'],
    ]);
  });

  it('gives no delta to a provider the cap skipped on every fixture', () => {
    const openai = aggregateResults([
      result('anthropic', 'one', scored(3)),
      result('openai', 'one', { kind: 'skipped', reason: 'cap' }),
    ]).find((s) => s.provider === 'openai');

    expect(openai).toMatchObject({
      deltaVsBaseline: null,
      verdict: 'incomplete',
    });
  });

  it('has no verdict without an Anthropic baseline', () => {
    const [openai] = aggregateResults([result('openai', 'one', scored(4))]);

    expect(openai).toMatchObject({
      verdict: 'no-baseline',
      deltaVsBaseline: null,
    });
  });
});
