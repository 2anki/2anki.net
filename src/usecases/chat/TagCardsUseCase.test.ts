import { vi } from 'vitest';

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/createAiCreditReaders', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../services/events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import { parseTagsResponse, TagCardsUseCase } from './TagCardsUseCase';
import { extractCards } from './ChatUseCase';
import { InMemoryChatMessagesRepository } from '../../data_layer/ChatMessagesRepository';
import {
  AiCreditsExhaustedError,
  resetAiSpendClaims,
} from '../../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../../lib/claude/aiCredits/inflightReservations';
import {
  aiBudgetEdge,
  resetAiBudgetEdge,
  spendEveryCredit,
} from '../../test/fakes/aiBudgetEdge';
import {
  fakeAnthropicReplying,
  fakeAnthropicReturning,
} from '../../test/fakes/anthropicClient';
import { storedAiProviderChoices } from '../../test/fakes/aiProviderChoices';
import { AiProviderUnavailableError } from '../../lib/claude/providers/AiProviderUnavailableError';

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  resetAiBudgetEdge();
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
    spendEveryCredit();
    const { client, create } = fakeAnthropicReplying('[["geography"]]');
    const useCase = new TagCardsUseCase(client);

    await expect(
      useCase.execute({ cards: [{ front: 'q', back: 'a' }], userId: 7 })
    ).rejects.toBeInstanceOf(AiCreditsExhaustedError);
    expect(create).not.toHaveBeenCalled();
    expect(aiBudgetEdge.balanceReads).toBe(1);
  });

  it('refuses the tagging call and reads no balance when the picked provider is not offered', async () => {
    storedAiProviderChoices.set(7, 'openai');
    const { client, create } = fakeAnthropicReplying('[["geography"]]');
    const useCase = new TagCardsUseCase(client);

    await expect(
      useCase.execute({ cards: [{ front: 'q', back: 'a' }], userId: 7 })
    ).rejects.toBeInstanceOf(AiProviderUnavailableError);
    expect(create).not.toHaveBeenCalled();
    expect(aiBudgetEdge.balanceReads).toBe(0);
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
    expect(aiBudgetEdge.balanceReads).toBe(1);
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

  it('persists tags into the assistant reply that holds the tagged cards', async () => {
    const { client } = fakeAnthropicReplying('[["geography","norway"]]');
    const repo = new InMemoryChatMessagesRepository();
    const messageId = await repo.insert({
      userId: 7,
      conversationId: 13,
      role: 'assistant',
      content:
        'Here you go:\n\n```json\n[{"front":"Capital?","back":"Oslo"}]\n```\n\nLet me know.',
    });
    const updateContent = vi.spyOn(repo, 'updateContent');

    const result = await new TagCardsUseCase(client, repo).execute({
      cards: [{ front: 'Capital?', back: 'Oslo' }],
      userId: 7,
      conversationId: 13,
    });

    expect(result).toEqual({ tags: [['geography', 'norway']], saved: true });
    const updated = updateContent.mock.calls[0][0];
    expect(updated.messageId).toBe(messageId);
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
      listAssistantInConversation: vi.fn(),
      updateContent: vi.fn(),
      deleteById: vi.fn(),
      deleteAllForUser: vi.fn(),
      clearAttachmentTextCreatedBetween: vi.fn(),
    };
    const useCase = new TagCardsUseCase(client, repo);
    await useCase.execute({
      cards: [{ front: 'q', back: 'a' }],
      userId: 7,
    });
    expect(repo.listAssistantInConversation).not.toHaveBeenCalled();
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

  function storedDeck(content: string): unknown {
    const json = /```json\n([\s\S]*?)\n```/.exec(content)?.[1];
    return JSON.parse(json ?? 'null');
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

  it('keeps multiple-choice answers, rationale and basic cards when adding tags', async () => {
    const { client } = fakeAnthropicReplying('[["alphabet"],["math"]]');
    const mcq = {
      front: 'First letter?',
      options: ['A', 'B', 'C', 'D'],
      correct_index: 0,
      rationale: 'A comes first.',
    };
    const basic = { front: '2 + 2', back: '4' };
    const { repo } = await conversationWithAssistantReply(
      `Quiz.\nDeck: Mixed\n\`\`\`json\n${JSON.stringify([mcq, basic])}\n\`\`\`\nEnd.`
    );
    const result = await new TagCardsUseCase(client, repo).execute({
      cards: [{ front: mcq.front, back: '' }, basic],
      userId: 7,
      conversationId: 13,
    });
    expect(result.saved).toBe(true);
    const content = (await storedContent(repo)) ?? '';
    expect(storedDeck(content)).toEqual([
      { ...mcq, tags: ['alphabet'] },
      { ...basic, tags: ['math'] },
    ]);
    expect(extractCards(content, true)).toMatchObject({
      cards: [
        { correctIndex: 0, tags: ['alphabet'] },
        { ...basic, tags: ['math'] },
      ],
      contentBefore: 'Quiz.',
      deckName: 'Mixed',
      contentAfter: 'End.',
    });
  });

  it('reports unsaved without a billed call when the conversation has no assistant reply', async () => {
    const { client, create } = fakeAnthropicReplying('[["geography"]]');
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

    expect(result).toEqual({
      tags: [[]],
      saved: false,
      reason: 'no_matching_deck',
    });
    expect(updateContent).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(aiBudgetEdge.balanceReads).toBe(0);
  });

  it('reports unsaved without a billed call and leaves the reply as it was when it holds no cards', async () => {
    const { client, create } = fakeAnthropicReplying('[["geography"]]');
    const reply = 'Which topic should the cards cover?';
    const { repo } = await conversationWithAssistantReply(reply);
    const updateContent = vi.spyOn(repo, 'updateContent');

    const result = await new TagCardsUseCase(client, repo).execute({
      cards: [{ front: 'q', back: 'a' }],
      userId: 7,
      conversationId: 13,
    });

    expect(result).toEqual({
      tags: [[]],
      saved: false,
      reason: 'no_matching_deck',
    });
    expect(updateContent).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(await storedContent(repo)).toBe(reply);
  });

  it('writes nothing and makes no billed call for a deck whose cards differ from the ones tagged', async () => {
    const { client, create } = fakeAnthropicReplying('[["geography"]]');
    const stored =
      '```json\n[{"front":"Capital?","back":"Oslo"},{"front":"2 + 2","back":"4"}]\n```';
    const { repo } = await conversationWithAssistantReply(stored);
    const updateContent = vi.spyOn(repo, 'updateContent');

    const result = await new TagCardsUseCase(client, repo).execute({
      cards: [{ front: 'Capital?', back: 'Oslo' }],
      userId: 7,
      conversationId: 13,
    });

    expect(result).toEqual({
      tags: [[]],
      saved: false,
      reason: 'no_matching_deck',
    });
    expect(updateContent).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(await storedContent(repo)).toBe(stored);
  });

  it('makes no billed call on any retry of a save that cannot land', async () => {
    const { client, create } = fakeAnthropicReplying('[["geography"]]');
    const { repo } = await conversationWithAssistantReply(
      '```json\n[{"front":"Capital?","back":"Oslo"}]\n```'
    );
    const useCase = new TagCardsUseCase(client, repo);
    const request = {
      cards: [{ front: 'Edited?', back: 'Oslo' }],
      userId: 7,
      conversationId: 13,
    };

    const first = await useCase.execute(request);
    const retry = await useCase.execute(request);

    expect([first, retry]).toEqual([
      { tags: [[]], saved: false, reason: 'no_matching_deck' },
      { tags: [[]], saved: false, reason: 'no_matching_deck' },
    ]);
    expect(create).not.toHaveBeenCalled();
    expect(aiBudgetEdge.balanceReads).toBe(0);
  });

  it('refuses a user out of credits when the conversation holds the tagged deck', async () => {
    spendEveryCredit();
    const { client, create } = fakeAnthropicReplying('[["geography"]]');
    const { repo } = await conversationWithAssistantReply(
      '```json\n[{"front":"Capital?","back":"Oslo"}]\n```'
    );

    await expect(
      new TagCardsUseCase(client, repo).execute({
        cards: [{ front: 'Capital?', back: 'Oslo' }],
        userId: 7,
        conversationId: 13,
      })
    ).rejects.toBeInstanceOf(AiCreditsExhaustedError);
    expect(create).not.toHaveBeenCalled();
  });

  it('reports unsaved to a user out of credits when no stored deck matches', async () => {
    spendEveryCredit();
    const { client, create } = fakeAnthropicReplying('[["geography"]]');
    const { repo } = await conversationWithAssistantReply(
      '```json\n[{"front":"Capital?","back":"Oslo"}]\n```'
    );

    const result = await new TagCardsUseCase(client, repo).execute({
      cards: [{ front: 'Edited?', back: 'Oslo' }],
      userId: 7,
      conversationId: 13,
    });

    expect(result).toEqual({
      tags: [[]],
      saved: false,
      reason: 'no_matching_deck',
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('tags the deck the request named when a newer deck of the same length landed first', async () => {
    const { client } = fakeAnthropicReplying('[["geography"]]');
    const repo = new InMemoryChatMessagesRepository();
    await repo.insert({
      userId: 7,
      conversationId: 13,
      role: 'assistant',
      content: '```json\n[{"front":"Capital of Norway?","back":"Oslo"}]\n```',
    });
    const mathDeck =
      '```json\n[{"front":"2 + 2","back":"4","tags":["addition"]}]\n```';
    await repo.insert({
      userId: 7,
      conversationId: 13,
      role: 'assistant',
      content: mathDeck,
    });

    const result = await new TagCardsUseCase(client, repo).execute({
      cards: [{ front: 'Capital of Norway?', back: 'Oslo' }],
      userId: 7,
      conversationId: 13,
    });

    expect(result.saved).toBe(true);
    const replies = await repo.listAssistantInConversation({
      userId: 7,
      conversationId: 13,
    });
    expect(replies.map((r) => storedDeck(r.content))).toEqual([
      [{ front: '2 + 2', back: '4', tags: ['addition'] }],
      [{ front: 'Capital of Norway?', back: 'Oslo', tags: ['geography'] }],
    ]);
  });

  it('tags the deck above a prose-only follow-up and keeps it after reload', async () => {
    const { client } = fakeAnthropicReplying('[["geography"],["geography"]]');
    const repo = new InMemoryChatMessagesRepository();
    await repo.insert({
      userId: 7,
      conversationId: 13,
      role: 'assistant',
      content:
        '```json\n[{"front":"Capital of Norway?","back":"Oslo"},{"front":"Capital of Peru?","back":"Lima"}]\n```',
    });
    const followUp = 'Happy to help with anything else.';
    await repo.insert({
      userId: 7,
      conversationId: 13,
      role: 'assistant',
      content: followUp,
    });

    const result = await new TagCardsUseCase(client, repo).execute({
      cards: [
        { front: 'Capital of Norway?', back: 'Oslo' },
        { front: 'Capital of Peru?', back: 'Lima' },
      ],
      userId: 7,
      conversationId: 13,
    });

    expect(result.saved).toBe(true);
    const [latest, deck] = await repo.listAssistantInConversation({
      userId: 7,
      conversationId: 13,
    });
    expect(latest.content).toBe(followUp);
    expect(extractCards(deck.content, true).cards).toEqual([
      { front: 'Capital of Norway?', back: 'Oslo', tags: ['geography'] },
      { front: 'Capital of Peru?', back: 'Lima', tags: ['geography'] },
    ]);
  });

  it('matches a cloze deck shown as basic cards for a note type without cloze', async () => {
    const { client } = fakeAnthropicReplying('[["geography"]]');
    const stored =
      '```json\n[{"front":"The capital of Norway is {{c1::Oslo}}","back":""}]\n```';
    const { repo } = await conversationWithAssistantReply(stored);
    const shownCards = extractCards(stored, true, true).cards ?? [];

    const result = await new TagCardsUseCase(client, repo).execute({
      cards: shownCards.map((c) => ({ front: c.front, back: c.back })),
      userId: 7,
      conversationId: 13,
    });

    expect(result.saved).toBe(true);
    expect(storedDeck((await storedContent(repo)) ?? '')).toEqual([
      {
        front: 'The capital of Norway is {{c1::Oslo}}',
        back: '',
        tags: ['geography'],
      },
    ]);
  });

  it.each([
    ['malformed output', 'sorry, no tags'],
    ['empty lists', '[[],[]]'],
  ])(
    'keeps the existing tags and reports unsaved for %s',
    async (_name, text) => {
      const { client } = fakeAnthropicReplying(text);
      const stored =
        '```json\n[{"front":"q1","back":"a1","tags":["old"]},{"front":"q2","back":"a2"}]\n```';
      const { repo } = await conversationWithAssistantReply(stored);

      const result = await new TagCardsUseCase(client, repo).execute({
        cards: [
          { front: 'q1', back: 'a1' },
          { front: 'q2', back: 'a2' },
        ],
        userId: 7,
        conversationId: 13,
      });

      expect(result).toEqual({ tags: [[], []], saved: false });
      expect(await storedContent(repo)).toBe(stored);
    }
  );

  it('keeps the existing tags of a card the model left untagged', async () => {
    const { client } = fakeAnthropicReplying('[[],["math"]]');
    const { repo } = await conversationWithAssistantReply(
      '```json\n[{"front":"q1","back":"a1","tags":["old"]},{"front":"q2","back":"a2"}]\n```'
    );

    const result = await new TagCardsUseCase(client, repo).execute({
      cards: [
        { front: 'q1', back: 'a1' },
        { front: 'q2', back: 'a2' },
      ],
      userId: 7,
      conversationId: 13,
    });

    expect(result).toEqual({ tags: [[], ['math']], saved: true });
    expect(storedDeck((await storedContent(repo)) ?? '')).toEqual([
      { front: 'q1', back: 'a1', tags: ['old'] },
      { front: 'q2', back: 'a2', tags: ['math'] },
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
