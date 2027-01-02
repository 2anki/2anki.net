import {
  CHUNK_MAX_TOKENS,
  SYSTEM_PROMPT,
  chunkHtmlByDetails,
} from '../../src/lib/claude/ClaudeService';
import { computeUsageCostUsd } from '../../src/lib/claude/pricing';
import type { LoadedFixture } from './corpus';
import { JUDGE_MAX_TOKENS, JUDGE_SYSTEM_PROMPT } from './judge';
import {
  providerCallHoldUsd,
  tokensForChars,
  worstCaseCallUsd,
} from './spendLedger';

const JOB_PART_CHARS = 3_000;
const TYPICAL_CHUNK_OUTPUT_TOKENS = 4_000;
const TYPICAL_JUDGE_OUTPUT_TOKENS = 600;

export interface PlannedProvider {
  id: string;
  model: string;
}

export interface RunEstimate {
  generationCalls: number;
  judgeCalls: number;
  typicalUsd: number;
  worstCaseUsd: number;
  typicalUsdByAccount: Map<string, number>;
}

function typicalCallUsd(
  model: string,
  inputChars: number,
  outputTokens: number
): number {
  return computeUsageCostUsd(model, {
    input_tokens: tokensForChars(inputChars),
    output_tokens: outputTokens,
  });
}

export function estimateRun(
  fixtures: LoadedFixture[],
  providers: PlannedProvider[],
  judge: PlannedProvider
): RunEstimate {
  const typicalUsdByAccount = new Map<string, number>();
  const addTypical = (account: string, usd: number) =>
    typicalUsdByAccount.set(
      account,
      (typicalUsdByAccount.get(account) ?? 0) + usd
    );
  let generationCalls = 0;
  let judgeCalls = 0;
  let worstCaseUsd = 0;

  for (const fixture of fixtures) {
    const chunks = chunkHtmlByDetails(fixture.html);
    const judgeInputChars =
      JUDGE_SYSTEM_PROMPT.length + fixture.html.length * 2;
    for (const provider of providers) {
      for (const chunk of chunks) {
        const inputChars = SYSTEM_PROMPT.length + chunk.length + JOB_PART_CHARS;
        generationCalls += 1;
        addTypical(
          provider.id,
          typicalCallUsd(
            provider.model,
            inputChars,
            TYPICAL_CHUNK_OUTPUT_TOKENS
          )
        );
        worstCaseUsd += providerCallHoldUsd(
          provider.id,
          provider.model,
          inputChars,
          CHUNK_MAX_TOKENS
        );
      }
      judgeCalls += 1;
      addTypical(
        judge.id,
        typicalCallUsd(
          judge.model,
          judgeInputChars,
          TYPICAL_JUDGE_OUTPUT_TOKENS
        )
      );
      worstCaseUsd += worstCaseCallUsd(
        judge.model,
        judgeInputChars,
        JUDGE_MAX_TOKENS
      );
    }
  }

  const typicalUsd = [...typicalUsdByAccount.values()].reduce(
    (total, usd) => total + usd,
    0
  );
  return {
    generationCalls,
    judgeCalls,
    typicalUsd,
    worstCaseUsd,
    typicalUsdByAccount,
  };
}
