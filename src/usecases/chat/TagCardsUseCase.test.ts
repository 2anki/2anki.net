import { vi } from 'vitest';

const budgetEdge = vi.hoisted(() => ({
  grantCredits: 250,
  spentUsd: 0,
  balanceReads: 0,
}));

vi.mock('../../data_layer', () => ({ getDatabase: () => ({}) }));

vi.mock('../../data_layer/createAiCreditReaders', () => ({
  createAiCreditReaders: () => ({
    getPlanInputs: async () => {
      budgetEdge.balanceReads += 1;
      return {
        passes: [],
        subscriptions: [],
        patreon: false,
        ankifyAccess: false,
      };
    },
    sumActiveCredits: async () => budgetEdge.grantCredits,
    sumActivePurchasedCredits: async () => budgetEdge.grantCredits,
    activeGrantWindow: async () => ({
      windowStart: new Date('2026-11-20T00:00:00.000Z'),
      windowEnd: new Date('2027-02-18T00:00:00.000Z'),
    }),
    activeGrantsLeft: async () => [],
    userCostSince: async () => budgetEdge.spentUsd,
    userCostSplitSince: async () => ({
      costUsd: budgetEdge.spentUsd,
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
    record: () => undefined,
    flushDurable: () => Promise.resolve(),
  }),
  resetEventsSinkForTesting: () => undefined,
}));

import { parseTagsResponse, TagCardsUseCase } from './TagCardsUseCase';
import { InMemoryChatMessagesRepository } from '../../data_layer/ChatMessagesRepository';
import {
  AiCreditsExhaustedError,
  resetAiSpendClaims,
} from '../../lib/claude/aiSpendGuard';
import { CREDIT_UNIT_USD } from '../../lib/claude/aiCredits/balance';
import { resetInflightReservations } from '../../lib/claude/aiCredits/inflightReservations';
import {
  fakeAnthropicReplying,
  fakeAnthropicReturning,
} from '../../test/fakes/anthropicClient';

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  budgetEdge.grantCredits = 250;
  budgetEdge.spentUsd = 0;
  budgetEdge.balanceReads = 0;
});

describe('parseTagsResponse', () => {
  it('returns one normalized list per card', () => {
    const out = parseTagsResponse(
      '[["geography","norway"],["math","fractions"]]',
      2
    );
    expect(out).toEqual([
      ['geography', 'norway'],
      ['math', 'fractions'],
    ]);
  });

  it('lowercases, hyphenates spaces, strips junk', () => {
    const out = parseTagsResponse('[["Cellular Biology","ATP!!"]]', 1);
    expect(out).toEqual([['cellular-biology', 'atp']]);
  });

  it('drops duplicates and caps at three per card', () => {
    const out = parseTagsResponse('[["a","a","b","c","d","e"]]', 1);
    expect(out[0]).toHaveLength(3);
    expect(out[0]).toEqual(['a', 'b', 'c']);
  });

  it('strips fenced markdown wrapping', () => {
    const out = parseTagsResponse('```json\n[["chemistry"]]\n```', 1);
    expect(out).toEqual([['chemistry']]);
  });

  it('falls back to empty arrays on malformed JSON', () => {
    const out = parseTagsResponse('not json', 3);
    expect(out).toEqual([[], [], []]);
  });

  it('pads to expectedLength when model returns fewer entries', () => {
    const out = parseTagsResponse('[["one"]]', 3);
    expect(out).toEqual([['one'], [], []]);
  });

  it('rejects tags that fail the slug pattern', () => {
    const out = parseTagsResponse(
      '[["-leading-dash","valid","this-is-way-too-long-to-keep-around"]]',
      1
    );
    expect(out[0]).toEqual(['valid']);
  });
});

describe('TagCardsUseCase', () => {
  it('returns empty tags array when no cards are passed', async () => {
    const { client } = fakeAnthropicReplying('');
    const useCase = new TagCardsUseCase(client);
    const result = await useCase.execute({ cards: [] });
    expect(result).toEqual({ tags: [] });
  });

  it('refuses the tagging call when the reservation guard is exhausted', async () => {
    budgetEdge.spentUsd = budgetEdge.grantCredits * CREDIT_UNIT_USD;
    const { client, create } = fakeAnthropicReplying('[["geography"]]');
    const useCase = new TagCardsUseCase(client);

    await expect(
      useCase.execute({ cards: [{ front: 'q', back: 'a' }], userId: 7 })
    ).rejects.toBeInstanceOf(AiCreditsExhaustedError);
    expect(create).not.toHaveBeenCalled();
    expect(budgetEdge.balanceReads).toBeGreaterThan(0);
  });

  it('reads the balance and runs the tagging call for a user with credits left', async () => {
    const { client, create } = fakeAnthropicReplying('[["geography"]]');
    const useCase = new TagCardsUseCase(client);

    const result = await useCase.execute({
      cards: [{ front: 'q', back: 'a' }],
      userId: 7,
    });

    expect(result).toEqual({ tags: [['geography']] });
    expect(create).toHaveBeenCalledTimes(1);
    expect(budgetEdge.balanceReads).toBeGreaterThan(0);
  });

  it('calls Anthropic with haiku and returns parsed tags', async () => {
    const { client, create } = fakeAnthropicReplying(
      '[["geography"],["math"]]'
    );
    const useCase = new TagCardsUseCase(client);
    const result = await useCase.execute({
      cards: [
        { front: 'Capital of Norway?', back: 'Oslo' },
        { front: '2 + 2', back: '4' },
      ],
    });
    expect(result.tags).toEqual([['geography'], ['math']]);
    const call = create.mock.calls[0][0];
    expect(call.model).toBe('claude-haiku-4-5-20251001');
  });

  it('persists tags by rewriting the latest assistant message when repo + conversation are provided', async () => {
    const { client } = fakeAnthropicReplying('[["geography","norway"]]');
    const stored =
      'Here you go:\n\n```json\n[{"front":"Capital?","back":"Oslo"}]\n```\n\nLet me know.';
    const repo = {
      insert: vi.fn(),
      listForConversation: vi.fn().mockResolvedValue([]),
      findLatestAssistantInConversation: vi
        .fn()
        .mockResolvedValue({ id: 42, content: stored }),
      updateContent: vi.fn().mockResolvedValue(true),
      deleteById: vi.fn().mockResolvedValue(true),
      deleteAllForUser: vi.fn().mockResolvedValue(0),
    };
    const useCase = new TagCardsUseCase(client, repo);
    await useCase.execute({
      cards: [{ front: 'Capital?', back: 'Oslo' }],
      userId: 7,
      conversationId: 13,
    });
    expect(repo.findLatestAssistantInConversation).toHaveBeenCalledWith({
      userId: 7,
      conversationId: 13,
    });
    expect(repo.updateContent).toHaveBeenCalled();
    const updated = repo.updateContent.mock.calls[0][0] as {
      messageId: number;
      userId: number;
      content: string;
    };
    expect(updated.messageId).toBe(42);
    expect(updated.userId).toBe(7);
    expect(updated.content).toContain('"tags":["geography","norway"]');
    expect(updated.content).toContain('Here you go:');
    expect(updated.content).toContain('Let me know.');
  });

  it('does not touch the DB when conversationId is omitted', async () => {
    const { client } = fakeAnthropicReplying('[["geography"]]');
    const repo = {
      insert: vi.fn(),
      listForConversation: vi.fn().mockResolvedValue([]),
      findLatestAssistantInConversation: vi.fn(),
      updateContent: vi.fn(),
      deleteById: vi.fn(),
      deleteAllForUser: vi.fn(),
    };
    const useCase = new TagCardsUseCase(client, repo);
    await useCase.execute({
      cards: [{ front: 'q', back: 'a' }],
      userId: 7,
    });
    expect(repo.findLatestAssistantInConversation).not.toHaveBeenCalled();
    expect(repo.updateContent).not.toHaveBeenCalled();
  });

  it('tags cards regardless of how many messages the user has sent', async () => {
    const { client, create } = fakeAnthropicReplying('[["geography"]]');
    const repo = new InMemoryChatMessagesRepository();
    for (let i = 0; i < 50; i++) {
      await repo.insert({
        userId: 7,
        conversationId: null,
        role: 'user',
        content: `msg ${i}`,
      });
    }
    const useCase = new TagCardsUseCase(client, repo);

    const result = await useCase.execute({
      cards: [{ front: 'q', back: 'a' }],
      userId: 7,
    });

    expect(result.tags).toEqual([['geography']]);
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe('TagCardsUseCase persisting tags to the conversation', () => {
  async function conversationWithAssistantReply(content: string) {
    const repo = new InMemoryChatMessagesRepository();
    const messageId = await repo.insert({
      userId: 7,
      conversationId: 13,
      role: 'assistant',
      content,
    });
    return { repo, messageId };
  }

  async function storedContent(
    repo: InMemoryChatMessagesRepository
  ): Promise<string | undefined> {
    const latest = await repo.findLatestAssistantInConversation({
      userId: 7,
      conversationId: 13,
    });
    return latest?.content;
  }

  it('returns the tags and writes nothing when the conversation has no assistant reply', async () => {
    const { client } = fakeAnthropicReplying('[["geography"]]');
    const repo = new InMemoryChatMessagesRepository();
    await repo.insert({
      userId: 7,
      conversationId: 13,
      role: 'user',
      content: 'make me cards',
    });
    const updateContent = vi.spyOn(repo, 'updateContent');

    const result = await new TagCardsUseCase(client, repo).execute({
      cards: [{ front: 'q', back: 'a' }],
      userId: 7,
      conversationId: 13,
    });

    expect(result).toEqual({ tags: [['geography']] });
    expect(updateContent).not.toHaveBeenCalled();
  });

  it('returns the tags and leaves the reply as it was when it holds no cards', async () => {
    const { client } = fakeAnthropicReplying('[["geography"]]');
    const reply = 'Which topic should the cards cover?';
    const { repo } = await conversationWithAssistantReply(reply);
    const updateContent = vi.spyOn(repo, 'updateContent');

    const result = await new TagCardsUseCase(client, repo).execute({
      cards: [{ front: 'q', back: 'a' }],
      userId: 7,
      conversationId: 13,
    });

    expect(result).toEqual({ tags: [['geography']] });
    expect(updateContent).not.toHaveBeenCalled();
    expect(await storedContent(repo)).toBe(reply);
  });

  it('gives stored cards beyond the tagged ones an empty tag list', async () => {
    const { client } = fakeAnthropicReplying('[["geography"]]');
    const { repo } = await conversationWithAssistantReply(
      '```json\n[{"front":"Capital?","back":"Oslo"},{"front":"2 + 2","back":"4"}]\n```'
    );

    await new TagCardsUseCase(client, repo).execute({
      cards: [{ front: 'Capital?', back: 'Oslo' }],
      userId: 7,
      conversationId: 13,
    });

    const content = await storedContent(repo);
    const json = /```json\n([\s\S]*?)\n```/.exec(content ?? '')?.[1];
    expect(JSON.parse(json ?? 'null')).toEqual([
      { front: 'Capital?', back: 'Oslo', tags: ['geography'] },
      { front: '2 + 2', back: '4', tags: [] },
    ]);
  });
});

describe('parseTagsResponse guard for malformed and wrong-shaped output', () => {
  it.each([
    ['empty string', ''],
    ['truncated array', '[["geography","nor'],
    ['prose around the array', 'Here: [["a"]]'],
    ['unterminated fence', '```json\n[["a"'],
  ])('returns empty lists for malformed JSON: %s', (_name, text) => {
    expect(parseTagsResponse(text, 2)).toEqual([[], []]);
  });

  it.each([
    ['object', '{"tags":[["a"]]}'],
    ['object keyed by index', '{"0":["a"],"1":["b"]}'],
    ['null', 'null'],
    ['number', '42'],
    ['string', '"geography"'],
    ['boolean', 'true'],
  ])('returns empty lists when the top level is a %s', (_name, text) => {
    expect(parseTagsResponse(text, 2)).toEqual([[], []]);
  });

  it.each([
    ['strings instead of arrays', '["geography","math"]'],
    ['objects instead of arrays', '[{"tags":["a"]},{"tags":["b"]}]'],
    ['nulls', '[null,null]'],
    ['numbers', '[1,2]'],
  ])('returns empty lists when each entry is %s', (_name, text) => {
    expect(parseTagsResponse(text, 2)).toEqual([[], []]);
  });

  it.each([
    ['numbers', '[[1,2,3]]', []],
    ['null and booleans', '[[null,true,false]]', []],
    ['nested arrays and objects', '[[["a"],{"a":"b"}]]', []],
    ['mixed with a valid string', '[[1,null,"valid",{}]]', ['valid']],
  ])('drops non-string tags: %s', (_name, text, expected) => {
    expect(parseTagsResponse(text, 1)).toEqual([expected]);
  });

  it('applies the fallback per entry and keeps valid neighbours', () => {
    expect(parseTagsResponse('[["a"],"bad",["b"]]', 3)).toEqual([
      ['a'],
      [],
      ['b'],
    ]);
  });

  it('ignores entries beyond expectedLength', () => {
    expect(parseTagsResponse('[["a"],["b"],["c"]]', 2)).toEqual([['a'], ['b']]);
  });

  it('returns an empty result when expectedLength is zero', () => {
    expect(parseTagsResponse('not json', 0)).toEqual([]);
  });
});

describe('TagCardsUseCase with bad model output', () => {
  const cards = [
    { front: 'q1', back: 'a1' },
    { front: 'q2', back: 'a2' },
  ];

  it.each([
    ['malformed JSON', 'sorry, I cannot do that'],
    ['an object', '{"tags":[["a"],["b"]]}'],
    ['an array of strings', '["a","b"]'],
  ])('returns empty tags per card for %s', async (_name, text) => {
    const useCase = new TagCardsUseCase(fakeAnthropicReplying(text).client);
    const result = await useCase.execute({ cards });
    expect(result).toEqual({ tags: [[], []] });
  });

  it('returns empty tags when the response has no text block', async () => {
    const { client } = fakeAnthropicReturning([
      { type: 'tool_use', id: 't', name: 'n', input: {} },
    ]);
    const result = await new TagCardsUseCase(client).execute({ cards });
    expect(result).toEqual({ tags: [[], []] });
  });
});
