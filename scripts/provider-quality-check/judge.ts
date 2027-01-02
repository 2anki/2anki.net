import type Anthropic from '@anthropic-ai/sdk';

import { computeUsageCostUsd } from '../../src/lib/claude/pricing';
import type { CardModelProviderId } from '../../src/lib/claude/providers/CardModelProvider';
import { emptyUsage, type MeteredUsage } from './meteredProvider';
import { worstCaseCallUsd, type SpendLedger } from './spendLedger';

export const RUBRIC = [
  {
    key: 'correctness',
    question: 'Is every answer correct according to the source?',
  },
  {
    key: 'coverage',
    question: 'Do the cards cover the key facts of the source?',
  },
  {
    key: 'atomicity',
    question:
      'Does each card test one idea? A cloze card that deletes the items of one list counts as one idea.',
  },
  {
    key: 'frontClarity',
    question:
      'Is each front a clear prompt with exactly one right answer, readable without the back?',
  },
  {
    key: 'noHallucination',
    question:
      'Is every stated fact in the source? 5 means none added; 1 means many invented facts.',
  },
  {
    key: 'cardShape',
    question:
      'Is each card well formed: a non-empty front and back, valid {{c1::...}} cloze syntax where used, no stray markup or JSON?',
  },
] as const;

export type Criterion = (typeof RUBRIC)[number]['key'];

export type RubricScores = Record<Criterion, number>;

export interface JudgedCard {
  front: string;
  back: string;
  cloze: boolean;
}

export interface JudgeRequest {
  sourceHtml: string;
  cards: JudgedCard[];
}

export interface JudgeVerdict {
  scores: RubricScores;
  hallucinatedCards: number;
  notes: string;
}

export interface Judge {
  readonly account: CardModelProviderId;
  readonly model: string;
  score(request: JudgeRequest): Promise<JudgeVerdict>;
  usage(): MeteredUsage;
}

export const JUDGE_MODEL = 'claude-sonnet-5';

export const JUDGE_MAX_TOKENS = 8000;

export class JudgeReplyError extends Error {
  constructor(reason: string) {
    super(`The judge reply could not be read: ${reason}`);
    this.name = 'JudgeReplyError';
  }
}

export const JUDGE_SYSTEM_PROMPT = [
  'You grade Anki flashcards that were written from a source document.',
  'You are not told which system wrote them. Judge only the cards against the source, never against what you know yourself.',
  'Score each criterion from 1 (poor) to 5 (excellent) as a whole number:',
  ...RUBRIC.map((criterion) => `- ${criterion.key}: ${criterion.question}`),
  'Also count hallucinatedCards: how many cards state something the source does not say.',
  'Reply with one JSON object and nothing else:',
  `{${RUBRIC.map((criterion) => `"${criterion.key}": 1-5`).join(', ')}, "hallucinatedCards": 0, "notes": "at most two sentences"}`,
].join('\n');

export function buildJudgeMessage(request: JudgeRequest): string {
  const cards = request.cards.map((card, index) => ({ n: index + 1, ...card }));
  return `<source>\n${request.sourceHtml}\n</source>\n\n<cards>\n${JSON.stringify(cards, null, 1)}\n</cards>`;
}

function wholeScore(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new JudgeReplyError(`${field} is not a whole number`);
  }
  if (value < 1 || value > 5) {
    throw new JudgeReplyError(`${field} is outside 1 to 5`);
  }
  return value;
}

export function parseJudgeReply(text: string): JudgeVerdict {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new JudgeReplyError('no JSON object');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new JudgeReplyError('invalid JSON');
  }
  if (parsed == null || typeof parsed !== 'object') {
    throw new JudgeReplyError('not an object');
  }
  const reply = parsed as Record<string, unknown>;
  const scores = Object.fromEntries(
    RUBRIC.map((criterion) => [
      criterion.key,
      wholeScore(reply[criterion.key], criterion.key),
    ])
  ) as RubricScores;
  const hallucinated = reply.hallucinatedCards;
  if (
    typeof hallucinated !== 'number' ||
    !Number.isInteger(hallucinated) ||
    hallucinated < 0
  ) {
    throw new JudgeReplyError('hallucinatedCards is not a count');
  }
  return {
    scores,
    hallucinatedCards: hallucinated,
    notes: typeof reply.notes === 'string' ? reply.notes.slice(0, 500) : '',
  };
}

export type JudgeClient = Pick<Anthropic, 'messages'>;

export function createAnthropicJudge(
  client: JudgeClient,
  ledger: SpendLedger,
  model: string = JUDGE_MODEL
): Judge {
  const totals = emptyUsage();
  return {
    account: 'anthropic',
    model,
    usage: () => ({ ...totals }),
    async score(request) {
      const message = buildJudgeMessage(request);
      const chars = JUDGE_SYSTEM_PROMPT.length + message.length;
      const holdUsd = worstCaseCallUsd(model, chars, JUDGE_MAX_TOKENS);
      const hold = ledger.hold('anthropic', holdUsd);
      totals.calls += 1;
      let answer: Anthropic.Message;
      try {
        // One hold covers one billed attempt, so the SDK must not retry inside it.
        answer = await client.messages.create(
          {
            model,
            max_tokens: JUDGE_MAX_TOKENS,
            system: JUDGE_SYSTEM_PROMPT,
            messages: [{ role: 'user', content: message }],
          },
          { maxRetries: 0 }
        );
      } catch (error) {
        totals.costUsd += holdUsd;
        hold.settle(holdUsd);
        throw error;
      }
      const costUsd = computeUsageCostUsd(answer.model, answer.usage);
      totals.inputTokens += answer.usage.input_tokens;
      totals.outputTokens += answer.usage.output_tokens;
      totals.costUsd += costUsd;
      hold.settle(costUsd);
      const text = answer.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('');
      return parseJudgeReply(text);
    },
  };
}

export function createStubJudge(ledger: SpendLedger): Judge {
  const totals = emptyUsage();
  return {
    account: 'anthropic',
    model: 'stub-judge',
    usage: () => ({ ...totals }),
    async score(request) {
      const hold = ledger.hold('anthropic', 0.001);
      totals.calls += 1;
      hold.settle(0);
      const score = request.cards.length >= 4 ? 4 : 3;
      const reply = Object.fromEntries(
        RUBRIC.map((criterion) => [criterion.key, score])
      );
      return parseJudgeReply(
        JSON.stringify({ ...reply, hallucinatedCards: 0, notes: 'stub' })
      );
    },
  };
}
