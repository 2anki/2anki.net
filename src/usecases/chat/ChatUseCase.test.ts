import { onTestFinished, vi, type Mock } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import {
  ChatUseCase,
  type ChatCard,
  ChatAttachmentEmptyError,
  ChatConversationNotFoundError,
  ChatAttachmentsNotReplayableError,
  McqExtractionFailedError,
  ChatRegenerateUnansweredTurnError,
  extractCards,
  embedMcqCardsAsJsonBlock,
  rewriteAssistantContentWithTaggedCards,
} from './ChatUseCase';
import { ConversationsUseCase } from './ConversationsUseCase';
import type { ChatAttachment } from './buildAttachmentBlocks';
import { InMemoryChatMessagesRepository } from '../../data_layer/ChatMessagesRepository';
import { InMemoryConversationsRepository } from '../../data_layer/ConversationsRepository';
import { InMemoryChatAttachmentsRepository } from '../../data_layer/ChatAttachmentsRepository';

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

import { ConversionProcessPool } from '../../lib/conversionProcessPool';
import { resetConversionPoolForTesting } from '../../lib/conversionPool';
import { ConversionChildCrashedError } from '../../lib/workerTermination';
import { ChatAttachmentUnreadableError } from './extractAttachmentText';
import { AiProviderUnavailableError } from '../../lib/claude/providers/AiProviderUnavailableError';
import { storedAiProviderChoices } from '../../test/fakes/aiProviderChoices';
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
import { fakeAnthropicStreaming } from '../../test/fakes/anthropicClient';

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  resetAiBudgetEdge();
});

const ZIP_MIME = 'application/zip';
const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MARKDOWN_MIME = 'text/markdown';
const PLAIN_TEXT_MIME = 'text/plain';

function notionZip(files: Record<string, string>): Buffer {
  const entries: Record<string, Uint8Array> = {};
  for (const [name, contents] of Object.entries(files)) {
    entries[name] = strToU8(contents);
  }
  return Buffer.from(zipSync(entries));
}

function lastUserText(stream: Mock): string {
  const callArg = stream.mock.calls[0][0];
  const lastMessage = callArg.messages[callArg.messages.length - 1];
  if (typeof lastMessage.content === 'string') return lastMessage.content;
  const textBlock = lastMessage.content.find(
    (block: { type: string }) => block.type === 'text'
  );
  return textBlock?.text ?? '';
}

function mirrorTurnsIntoConversation(
  messagesRepo: InMemoryChatMessagesRepository,
  conversationsRepo: InMemoryConversationsRepository
): void {
  for (const row of messagesRepo.getAll()) {
    conversationsRepo.recordMessage({
      userId: row.user_id,
      conversationId: row.conversation_id,
      role: row.role,
      content: row.content,
      attachmentText: row.attachment_text,
      hadBinaryAttachments: row.had_binary_attachments,
    });
  }
}

const FREE_USER = { owner: 1 } as const;
const PATREON_USER = { owner: 2 } as const;

function buildAnthropicMockWithBlocks(content: unknown[]) {
  const { stream } = fakeAnthropicStreaming(content);
  return { messages: { stream } };
}

function buildAnthropicMock(responseContent: string) {
  return buildAnthropicMockWithBlocks([
    { type: 'text', text: responseContent },
  ]);
}

function buildUseCase(responseContent: string) {
  const messagesRepo = new InMemoryChatMessagesRepository();
  const conversationsRepo = new InMemoryConversationsRepository();
  const anthropic = buildAnthropicMock(responseContent);
  const useCase = new ChatUseCase(
    messagesRepo,
    conversationsRepo,
    anthropic as never
  );
  return { messagesRepo, conversationsRepo, anthropic, useCase };
}

function buildUseCaseWithBlocks(content: unknown[]) {
  const messagesRepo = new InMemoryChatMessagesRepository();
  const conversationsRepo = new InMemoryConversationsRepository();
  const anthropic = buildAnthropicMockWithBlocks(content);
  const useCase = new ChatUseCase(
    messagesRepo,
    conversationsRepo,
    anthropic as never
  );
  return { messagesRepo, conversationsRepo, anthropic, useCase };
}

describe('ChatUseCase', () => {
  describe('message history is never capped by a monthly quota', () => {
    it('answers a user with an arbitrarily large message history', async () => {
      const { messagesRepo, useCase } = buildUseCase('Paid response');
      for (let i = 0; i < 100; i++) {
        await messagesRepo.insert({
          userId: FREE_USER.owner,
          conversationId: null,
          role: 'user',
          content: `msg ${i}`,
        });
      }

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'question',
        conversationHistory: [],
      });
      expect(result.content).toBe('Paid response');
    });
  });

  describe('AI budget reservation guard', () => {
    it('refuses a user with no credits left without inserting a user message', async () => {
      const { anthropic, messagesRepo, useCase } = buildUseCase('unused');
      spendEveryCredit();

      await expect(
        useCase.execute({
          user: PATREON_USER,
          content: 'question',
          conversationHistory: [],
        })
      ).rejects.toBeInstanceOf(AiCreditsExhaustedError);

      expect(messagesRepo.getAll()).toHaveLength(0);
      expect(anthropic.messages.stream).not.toHaveBeenCalled();
      expect(aiBudgetEdge.balanceReads).toBe(1);
    });

    it('refuses a user whose picked AI provider is not offered without inserting a user message', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { anthropic, messagesRepo, useCase } = buildUseCase('unused');
      storedAiProviderChoices.set(PATREON_USER.owner, 'gemini');

      await expect(
        useCase.execute({
          user: PATREON_USER,
          content: 'question',
          conversationHistory: [],
        })
      ).rejects.toBeInstanceOf(AiProviderUnavailableError);

      expect(messagesRepo.getAll()).toHaveLength(0);
      expect(anthropic.messages.stream).not.toHaveBeenCalled();
      expect(aiBudgetEdge.balanceReads).toBe(0);
    });

    it('refuses to regenerate for a user whose picked AI provider is not offered', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { anthropic, messagesRepo, conversationsRepo, useCase } =
        buildUseCase('unused');
      const conversationId = await conversationsRepo.create({
        userId: PATREON_USER.owner,
        title: 'Regenerate after the provider went away',
      });
      await messagesRepo.insert({
        userId: PATREON_USER.owner,
        conversationId,
        role: 'user',
        content: 'first prompt',
      });
      storedAiProviderChoices.set(PATREON_USER.owner, 'mistral');

      await expect(
        useCase.regenerate({
          user: PATREON_USER,
          conversationId,
          templateSlug: null,
        })
      ).rejects.toBeInstanceOf(AiProviderUnavailableError);

      expect(anthropic.messages.stream).not.toHaveBeenCalled();
      expect(aiBudgetEdge.balanceReads).toBe(0);
    });

    it('reads the balance and answers a user with credits left', async () => {
      const { anthropic, useCase } = buildUseCase('answer');

      const result = await useCase.execute({
        user: PATREON_USER,
        content: 'question',
        conversationHistory: [],
      });

      expect(result.content).toBe('answer');
      expect(anthropic.messages.stream).toHaveBeenCalledTimes(1);
      expect(aiBudgetEdge.balanceReads).toBe(1);
    });
  });

  describe('model selection', () => {
    it('uses Sonnet 5 for free users', async () => {
      const { anthropic, useCase } = buildUseCase('answer');

      await useCase.execute({
        user: FREE_USER,
        content: 'question',
        conversationHistory: [],
      });

      expect(anthropic.messages.stream).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'claude-sonnet-5' })
      );
    });

    it('uses Sonnet 5 for patreon users', async () => {
      const { anthropic, useCase } = buildUseCase('answer');

      await useCase.execute({
        user: PATREON_USER,
        content: 'question',
        conversationHistory: [],
      });

      expect(anthropic.messages.stream).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'claude-sonnet-5' })
      );
    });
  });

  describe('card extraction', () => {
    it('extracts cards when response contains a JSON code block', async () => {
      const cards = [
        { front: 'Q1', back: 'A1' },
        { front: 'Q2', back: 'A2' },
      ];
      const responseText = `Here are your cards:\n\`\`\`json\n${JSON.stringify(cards)}\n\`\`\`\nHope that helps!`;
      const { useCase } = buildUseCase(responseText);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Make cards about photosynthesis',
        conversationHistory: [],
      });

      expect(result.cards).toEqual(cards);
    });

    it('extracts tags from JSON cards when present (persisted-tag round trip)', async () => {
      const cards = [
        { front: 'Capital?', back: 'Oslo', tags: ['geography', 'norway'] },
      ];
      const responseText = `Here:\n\`\`\`json\n${JSON.stringify(cards)}\n\`\`\``;
      const { useCase } = buildUseCase(responseText);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'noop',
        conversationHistory: [],
      });

      expect(result.cards?.[0].tags).toEqual(['geography', 'norway']);
    });

    it('returns no cards when response has no JSON block', async () => {
      const { useCase } = buildUseCase(
        'Photosynthesis is the process by which...'
      );

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Explain photosynthesis',
        conversationHistory: [],
      });

      expect(result.cards).toBeUndefined();
    });

    it('returns no cards when JSON block is not a front/back array', async () => {
      const responseText = 'Here is JSON:\n```json\n{"key": "value"}\n```';
      const { useCase } = buildUseCase(responseText);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'some question',
        conversationHistory: [],
      });

      expect(result.cards).toBeUndefined();
    });

    it.each([
      ['truncated JSON', '[{"front":"Q1","back":'],
      ['null', 'null'],
      ['a string', '"Q1"'],
      ['a number', '42'],
      ['an own __proto__ key', '{"__proto__":[{"front":"Q1","back":"A1"}]}'],
    ])(
      'answers a JSON block holding %s as prose with no cards',
      async (_label, block) => {
        const responseText = `Here:\n\`\`\`json\n${block}\n\`\`\``;
        const { useCase } = buildUseCase(responseText);

        const result = await useCase.execute({
          user: FREE_USER,
          content: 'Make cards',
          conversationHistory: [],
        });

        expect(result.cards).toBeUndefined();
        expect(result.content).toBe(responseText);
      }
    );

    it('keeps only the card entries that are objects with a string front and back', async () => {
      const block = JSON.stringify([
        null,
        7,
        'Q0',
        [],
        [{ front: 'nested', back: 'nested' }],
        { front: 1, back: 'A' },
        { front: 'Q1', back: 'A1', extra: { admin: true } },
      ]);
      const { useCase } = buildUseCase(`Here:\n\`\`\`json\n${block}\n\`\`\``);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Make cards',
        conversationHistory: [],
      });

      expect(result.cards).toEqual([{ front: 'Q1', back: 'A1' }]);
    });

    it('reads a __proto__ key inside a card as data, not as its front and back', async () => {
      const block =
        '[{"__proto__":{"front":"injected","back":"injected"}},{"front":"Q1","back":"A1"}]';
      const { useCase } = buildUseCase(`Here:\n\`\`\`json\n${block}\n\`\`\``);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Make cards',
        conversationHistory: [],
      });

      expect(result.cards).toEqual([{ front: 'Q1', back: 'A1' }]);
    });

    it('returns contentBefore and contentAfter when JSON block is surrounded by prose', async () => {
      const cards = [{ front: 'Q1', back: 'A1' }];
      const responseText = `Here are your cards:\n\`\`\`json\n${JSON.stringify(cards)}\n\`\`\`\nHope that helps!`;
      const { useCase } = buildUseCase(responseText);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Make cards',
        conversationHistory: [],
      });

      expect(result.contentBefore).toBe('Here are your cards:');
      expect(result.contentAfter).toBe('Hope that helps!');
    });

    it('returns contentBefore as undefined when no text before JSON block', async () => {
      const cards = [{ front: 'Q1', back: 'A1' }];
      const responseText = `\`\`\`json\n${JSON.stringify(cards)}\n\`\`\`\nHope that helps!`;
      const { useCase } = buildUseCase(responseText);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Make cards',
        conversationHistory: [],
      });

      expect(result.contentBefore).toBeUndefined();
      expect(result.contentAfter).toBe('Hope that helps!');
    });

    it('returns contentAfter as undefined when no text after JSON block', async () => {
      const cards = [{ front: 'Q1', back: 'A1' }];
      const responseText = `Here are your cards:\n\`\`\`json\n${JSON.stringify(cards)}\n\`\`\``;
      const { useCase } = buildUseCase(responseText);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Make cards',
        conversationHistory: [],
      });

      expect(result.contentBefore).toBe('Here are your cards:');
      expect(result.contentAfter).toBeUndefined();
    });

    it('returns undefined contentBefore and contentAfter when no JSON block present', async () => {
      const { useCase } = buildUseCase('Just plain text response.');

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Explain something',
        conversationHistory: [],
      });

      expect(result.contentBefore).toBeUndefined();
      expect(result.contentAfter).toBeUndefined();
    });

    it('extracts a trailing Deck: line as deckName and strips it from contentBefore', async () => {
      const cards = [{ front: 'Q1', back: 'A1' }];
      const responseText = `Here are your cards:\nDeck: Cell Biology — Mitosis\n\`\`\`json\n${JSON.stringify(cards)}\n\`\`\``;
      const { useCase } = buildUseCase(responseText);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Make cards',
        conversationHistory: [],
      });

      expect(result.deckName).toBe('Cell Biology — Mitosis');
      expect(result.contentBefore).toBe('Here are your cards:');
    });

    it('returns deckName when the Deck: line is the only prose before the block', async () => {
      const cards = [{ front: 'Q1', back: 'A1' }];
      const responseText = `Deck: Spanish Verbs\n\`\`\`json\n${JSON.stringify(cards)}\n\`\`\``;
      const { useCase } = buildUseCase(responseText);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Make cards',
        conversationHistory: [],
      });

      expect(result.deckName).toBe('Spanish Verbs');
      expect(result.contentBefore).toBeUndefined();
    });

    it('does not treat a mid-prose Deck: mention as the deck name', async () => {
      const cards = [{ front: 'Q1', back: 'A1' }];
      const responseText = `Deck: building is fun, as I always say.\nHere you go:\n\`\`\`json\n${JSON.stringify(cards)}\n\`\`\``;
      const { useCase } = buildUseCase(responseText);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Make cards',
        conversationHistory: [],
      });

      expect(result.deckName).toBeUndefined();
      expect(result.contentBefore).toBe(
        'Deck: building is fun, as I always say.\nHere you go:'
      );
    });

    it('omits deckName when no Deck: line is present', async () => {
      const cards = [{ front: 'Q1', back: 'A1' }];
      const responseText = `Here are your cards:\n\`\`\`json\n${JSON.stringify(cards)}\n\`\`\``;
      const { useCase } = buildUseCase(responseText);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Make cards',
        conversationHistory: [],
      });

      expect(result.deckName).toBeUndefined();
      expect(result.contentBefore).toBe('Here are your cards:');
    });

    it('normalizes stray cloze cards to plain front/back when templateSlug is basic', async () => {
      const cards = [
        { front: 'The capital of {{c1::France}} is Paris.', back: '' },
      ];
      const responseText = `\`\`\`json\n${JSON.stringify(cards)}\n\`\`\``;
      const { useCase } = buildUseCase(responseText);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Make basic cards',
        conversationHistory: [],
        templateSlug: 'basic',
      });

      expect(result.cards).toEqual([
        { front: 'The capital of [...] is Paris.', back: 'France' },
      ]);
    });

    it('joins multiple cloze answers on the back when templateSlug is basic', async () => {
      const cards = [
        {
          front: '{{c1::Mitochondria}} is the {{c2::powerhouse}} of the cell.',
          back: '',
        },
      ];
      const responseText = `\`\`\`json\n${JSON.stringify(cards)}\n\`\`\``;
      const { useCase } = buildUseCase(responseText);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Make basic cards',
        conversationHistory: [],
        templateSlug: 'basic',
      });

      expect(result.cards).toEqual([
        {
          front: '[...] is the [...] of the cell.',
          back: 'Mitochondria, powerhouse',
        },
      ]);
    });

    it('normalizes stray cloze when templateSlug is basic-and-reversed', async () => {
      const cards = [
        { front: 'The capital of {{c1::France}} is Paris.', back: '' },
      ];
      const responseText = `\`\`\`json\n${JSON.stringify(cards)}\n\`\`\``;
      const { useCase } = buildUseCase(responseText);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Make reversible cards',
        conversationHistory: [],
        templateSlug: 'basic-and-reversed',
      });

      expect(result.cards).toEqual([
        { front: 'The capital of [...] is Paris.', back: 'France' },
      ]);
    });

    it('passes cloze cards through untouched when templateSlug is cloze', async () => {
      const cards = [
        { front: 'The capital of {{c1::France}} is Paris.', back: '' },
      ];
      const responseText = `\`\`\`json\n${JSON.stringify(cards)}\n\`\`\``;
      const { useCase } = buildUseCase(responseText);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Make cloze cards',
        conversationHistory: [],
        templateSlug: 'cloze',
      });

      expect(result.cards).toEqual(cards);
    });
  });

  describe('message persistence', () => {
    it('saves both user and assistant messages with the same conversation_id', async () => {
      const { messagesRepo, useCase } = buildUseCase('Assistant reply');

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'User question',
        conversationHistory: [],
      });

      const all = messagesRepo.getAll();
      expect(all).toHaveLength(2);
      expect(all[0]).toMatchObject({
        user_id: FREE_USER.owner,
        role: 'user',
        content: 'User question',
        conversation_id: result.conversationId,
      });
      expect(all[1]).toMatchObject({
        user_id: FREE_USER.owner,
        role: 'assistant',
        content: 'Assistant reply',
        conversation_id: result.conversationId,
      });
    });
  });

  describe('draft auto-clear', () => {
    it('clears the conversation draft after a successful assistant reply', async () => {
      const { conversationsRepo, useCase } = buildUseCase('reply');
      const id = await conversationsRepo.create({
        userId: FREE_USER.owner,
        title: 'With draft',
      });
      await conversationsRepo.saveDraft({
        userId: FREE_USER.owner,
        conversationId: id,
        content: 'half-typed prompt',
      });

      await useCase.execute({
        user: FREE_USER,
        content: 'final prompt',
        conversationHistory: [],
        conversationId: id,
      });

      const conv = await conversationsRepo.findForUser({
        userId: FREE_USER.owner,
        conversationId: id,
      });
      expect(conv?.draft).toBeNull();
    });

    it('keeps a follow-up draft saved while the reply was still streaming', async () => {
      const { conversationsRepo, anthropic, useCase } = buildUseCase('unused');
      const id = await conversationsRepo.create({
        userId: FREE_USER.owner,
        title: 'With draft',
      });
      await conversationsRepo.saveDraft({
        userId: FREE_USER.owner,
        conversationId: id,
        content: 'Draft A',
      });
      anthropic.messages.stream.mockReturnValueOnce({
        on: vi.fn().mockReturnThis(),
        finalMessage: async () => {
          await conversationsRepo.saveDraft({
            userId: FREE_USER.owner,
            conversationId: id,
            content: 'Follow-up B',
          });
          return { content: [{ type: 'text', text: 'Reply to A' }] };
        },
      });

      await useCase.execute({
        user: FREE_USER,
        content: 'Draft A',
        conversationHistory: [],
        conversationId: id,
      });

      const conv = await conversationsRepo.findForUser({
        userId: FREE_USER.owner,
        conversationId: id,
      });
      expect(conv?.draft).toBe('Follow-up B');
    });

    it('leaves an unrelated draft alone when a reply is regenerated', async () => {
      const { messagesRepo, conversationsRepo, useCase } =
        buildUseCase('regenerated');
      const conversationId = await conversationsRepo.create({
        userId: FREE_USER.owner,
        title: 'Regenerate with draft',
      });
      await messagesRepo.insert({
        userId: FREE_USER.owner,
        conversationId,
        role: 'user',
        content: 'first prompt',
      });
      await messagesRepo.insert({
        userId: FREE_USER.owner,
        conversationId,
        role: 'assistant',
        content: 'first reply',
      });
      await conversationsRepo.saveDraft({
        userId: FREE_USER.owner,
        conversationId,
        content: 'next question',
      });

      await useCase.regenerate({
        user: FREE_USER,
        conversationId,
        templateSlug: null,
      });

      const conv = await conversationsRepo.findForUser({
        userId: FREE_USER.owner,
        conversationId,
      });
      expect(conv?.draft).toBe('next question');
    });

    const clarifyBlock = {
      type: 'tool_use',
      name: 'reply_without_cards',
      input: { message: 'Which chapter should the quiz cover?' },
    };

    async function draftAfterReply(params: {
      replyBlocks: unknown[];
      draftAtSubmit: string | null;
      draftSavedMidReply: string | null;
      sentContent: string;
      templateSlug?: string;
    }): Promise<string | null | undefined> {
      const { conversationsRepo, anthropic, useCase } = buildUseCase('unused');
      const id = await conversationsRepo.create({
        userId: FREE_USER.owner,
        title: 'Draft during reply',
      });
      if (params.draftAtSubmit != null) {
        await conversationsRepo.saveDraft({
          userId: FREE_USER.owner,
          conversationId: id,
          content: params.draftAtSubmit,
        });
      }
      anthropic.messages.stream.mockReturnValueOnce({
        on: vi.fn().mockReturnThis(),
        finalMessage: async () => {
          if (params.draftSavedMidReply != null) {
            await conversationsRepo.saveDraft({
              userId: FREE_USER.owner,
              conversationId: id,
              content: params.draftSavedMidReply,
            });
          }
          return { content: params.replyBlocks };
        },
      });

      await useCase.execute({
        user: FREE_USER,
        content: params.sentContent,
        conversationHistory: [],
        conversationId: id,
        templateSlug: params.templateSlug,
      });

      const conv = await conversationsRepo.findForUser({
        userId: FREE_USER.owner,
        conversationId: id,
      });
      return conv?.draft;
    }

    it('keeps a follow-up saved while a clarify reply was streaming', async () => {
      const draft = await draftAfterReply({
        replyBlocks: [clarifyBlock],
        draftAtSubmit: 'make a quiz',
        draftSavedMidReply: 'chapter 3 please',
        sentContent: 'make a quiz',
        templateSlug: 'mcq',
      });

      expect(draft).toBe('chapter 3 please');
    });

    it('clears an unchanged draft after a clarify reply', async () => {
      const draft = await draftAfterReply({
        replyBlocks: [clarifyBlock],
        draftAtSubmit: 'make a quiz',
        draftSavedMidReply: null,
        sentContent: 'make a quiz',
        templateSlug: 'mcq',
      });

      expect(draft).toBeNull();
    });

    it('keeps a follow-up saved while an MCQ card reply was streaming', async () => {
      const draft = await draftAfterReply({
        replyBlocks: [
          {
            type: 'tool_use',
            name: 'emit_mcq_cards',
            input: {
              cards: [
                {
                  front: 'Capital of Albania?',
                  options: ['Tirana', 'Durrës', 'Vlorë', 'Shkodër'],
                  correct_index: 0,
                  rationale: 'Tirana is the capital.',
                },
              ],
            },
          },
        ],
        draftAtSubmit: 'quiz on Albania',
        draftSavedMidReply: 'now one on Norway',
        sentContent: 'quiz on Albania',
        templateSlug: 'mcq',
      });

      expect(draft).toBe('now one on Norway');
    });

    it('clears the sent prompt when its draft save landed after the submit', async () => {
      const draft = await draftAfterReply({
        replyBlocks: [{ type: 'text', text: 'Reply' }],
        draftAtSubmit: null,
        draftSavedMidReply: 'Explain osmosis',
        sentContent: 'Explain osmosis',
      });

      expect(draft).toBeNull();
    });

    it('keeps a different follow-up saved mid-reply when there was no draft at submit', async () => {
      const draft = await draftAfterReply({
        replyBlocks: [{ type: 'text', text: 'Reply' }],
        draftAtSubmit: null,
        draftSavedMidReply: 'Explain diffusion',
        sentContent: 'Explain osmosis',
      });

      expect(draft).toBe('Explain diffusion');
    });
  });

  describe('conversation management', () => {
    it('creates a new conversation when no conversationId is provided', async () => {
      const { conversationsRepo, useCase } = buildUseCase('reply');

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'Hello there',
        conversationHistory: [],
      });

      const list = await conversationsRepo.listForUser(FREE_USER.owner);
      expect(list).toHaveLength(1);
      expect(list[0].id).toBe(result.conversationId);
    });

    it('auto-titles the new conversation from the first user message', async () => {
      const { conversationsRepo, useCase } = buildUseCase('reply');

      await useCase.execute({
        user: FREE_USER,
        content: 'Explain mitosis briefly please',
        conversationHistory: [],
      });

      const list = await conversationsRepo.listForUser(FREE_USER.owner);
      expect(list[0].title).toBe('Explain mitosis briefly please');
    });

    it('truncates long auto-titles with an ellipsis', async () => {
      const { conversationsRepo, useCase } = buildUseCase('reply');
      const longInput =
        'This is a very long opening user message that absolutely will exceed the auto title cap of sixty characters by a wide margin.';

      await useCase.execute({
        user: FREE_USER,
        content: longInput,
        conversationHistory: [],
      });

      const list = await conversationsRepo.listForUser(FREE_USER.owner);
      expect(list[0].title.length).toBeLessThanOrEqual(61);
      expect(list[0].title.endsWith('…')).toBe(true);
    });

    it('reuses an existing conversation when a valid conversationId is provided', async () => {
      const { conversationsRepo, messagesRepo, useCase } =
        buildUseCase('reply');
      const existingId = await conversationsRepo.create({
        userId: FREE_USER.owner,
        title: 'Already here',
      });

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'follow-up',
        conversationHistory: [],
        conversationId: existingId,
      });

      expect(result.conversationId).toBe(existingId);
      const all = messagesRepo.getAll();
      expect(all.every((m) => m.conversation_id === existingId)).toBe(true);
      const list = await conversationsRepo.listForUser(FREE_USER.owner);
      expect(list).toHaveLength(1);
    });

    it('throws ChatConversationNotFoundError when the conversationId does not exist', async () => {
      const { useCase } = buildUseCase('reply');

      await expect(
        useCase.execute({
          user: FREE_USER,
          content: 'nope',
          conversationHistory: [],
          conversationId: 9999,
        })
      ).rejects.toBeInstanceOf(ChatConversationNotFoundError);
    });

    it('throws ChatConversationNotFoundError when the conversationId belongs to another user', async () => {
      const { conversationsRepo, useCase } = buildUseCase('reply');
      const theirs = await conversationsRepo.create({
        userId: PATREON_USER.owner,
        title: 'Theirs',
      });

      await expect(
        useCase.execute({
          user: FREE_USER,
          content: 'sneaky',
          conversationHistory: [],
          conversationId: theirs,
        })
      ).rejects.toBeInstanceOf(ChatConversationNotFoundError);
    });
  });

  describe('attachments', () => {
    it('sends a mixed-content user turn when attachments are provided', async () => {
      const { anthropic, useCase } = buildUseCase('answer');
      const attachment = {
        mimeType: 'image/png',
        data: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      };

      await useCase.execute({
        user: FREE_USER,
        content: 'Explain this diagram',
        conversationHistory: [],
        attachments: [attachment],
      });

      const callArg = anthropic.messages.stream.mock.calls[0][0];
      expect(callArg.system[0].text).toContain('Read attached images and PDFs');
      expect(callArg.system[0].text).not.toContain(
        'works with text, not images'
      );
      const lastMessage = callArg.messages[callArg.messages.length - 1];
      expect(Array.isArray(lastMessage.content)).toBe(true);
      expect(lastMessage.content).toHaveLength(2);
      expect(lastMessage.content[0]).toMatchObject({ type: 'image' });
      expect(lastMessage.content[1]).toMatchObject({
        type: 'text',
        text: 'Explain this diagram',
      });
    });

    it('sends a plain string user turn when no attachments are provided', async () => {
      const { anthropic, useCase } = buildUseCase('answer');

      await useCase.execute({
        user: FREE_USER,
        content: 'Plain message',
        conversationHistory: [],
        attachments: [],
      });

      const callArg = anthropic.messages.stream.mock.calls[0][0];
      const lastMessage = callArg.messages[callArg.messages.length - 1];
      expect(typeof lastMessage.content).toBe('string');
      expect(lastMessage.content).toBe('Plain message');
    });

    it('stores plain text in chat_messages even when attachments are present', async () => {
      const { messagesRepo, useCase } = buildUseCase('answer');
      const attachment = {
        mimeType: 'application/pdf',
        data: Buffer.from([0x25, 0x50, 0x44, 0x46]),
      };

      await useCase.execute({
        user: FREE_USER,
        content: 'Summarize this PDF',
        conversationHistory: [],
        attachments: [attachment],
      });

      const all = messagesRepo.getAll();
      const userMsg = all.find((m) => m.role === 'user');
      expect(userMsg?.content).toBe('Summarize this PDF');
    });
  });

  describe('text-extractable attachments', () => {
    it.each<[string, ChatAttachment[]]>([
      ['blank text', [{ mimeType: PLAIN_TEXT_MIME, data: Buffer.from(' \n') }]],
      ['empty archive', [{ mimeType: ZIP_MIME, data: notionZip({}) }]],
      [
        'unreadable archive alongside valid files',
        [
          { mimeType: 'application/pdf', data: Buffer.from('%PDF') },
          { mimeType: MARKDOWN_MIME, data: Buffer.from('Some notes') },
          { mimeType: ZIP_MIME, data: notionZip({ 'images/a.jpg': 'photo' }) },
        ],
      ],
    ])(
      'rejects %s before saving or sending a turn',
      async (_label, attachments) => {
        const { anthropic, conversationsRepo, messagesRepo, useCase } =
          buildUseCase('answer');
        await expect(
          useCase.execute({
            user: FREE_USER,
            content: 'Make cards',
            conversationHistory: [],
            attachments,
          })
        ).rejects.toBeInstanceOf(ChatAttachmentEmptyError);
        expect(await conversationsRepo.listForUser(FREE_USER.owner)).toEqual(
          []
        );
        expect(messagesRepo.getAll()).toEqual([]);
        expect(anthropic.messages.stream).not.toHaveBeenCalled();
      }
    );

    it('includes all five long files in one turn within the shared budget', async () => {
      const { anthropic, useCase } = buildUseCase('answer');
      const sources = ['a', 'b', 'c', 'd', 'e'];
      await useCase.execute({
        user: FREE_USER,
        content: 'Make cards',
        conversationHistory: [],
        attachments: sources.map((letter) => ({
          mimeType: PLAIN_TEXT_MIME,
          fileName: letter + '.txt',
          data: Buffer.alloc(50_000, letter),
        })),
      });
      expect(anthropic.messages.stream).toHaveBeenCalledTimes(1);
      const prompt = lastUserText(anthropic.messages.stream);
      for (const letter of sources) {
        expect(prompt).toContain('<file name="' + letter + '.txt">');
        expect(prompt).toContain(letter.repeat(39_980));
        expect(prompt).not.toContain(letter.repeat(40_001));
      }
      expect(prompt.match(/\[…truncated\]/g)).toHaveLength(5);
    });

    it('injects markdown attachment text into the prompt', async () => {
      const { anthropic, useCase } = buildUseCase('answer');

      await useCase.execute({
        user: FREE_USER,
        content: 'Make cards from this',
        conversationHistory: [],
        attachments: [
          {
            mimeType: MARKDOWN_MIME,
            data: Buffer.from(
              '# Photosynthesis\n\nConverts light to energy.',
              'utf8'
            ),
            fileName: 'bio.md',
          },
        ],
      });

      const prompt = lastUserText(anthropic.messages.stream);
      expect(prompt).toContain('<file name="bio.md">');
      expect(prompt).toContain('Converts light to energy.');
      expect(prompt).toContain('Make cards from this');
    });

    it('injects plain text attachment text into the prompt', async () => {
      const { anthropic, useCase } = buildUseCase('answer');

      await useCase.execute({
        user: FREE_USER,
        content: 'Summarize',
        conversationHistory: [],
        attachments: [
          {
            mimeType: PLAIN_TEXT_MIME,
            data: Buffer.from('Mitosis has four phases.', 'utf8'),
            fileName: 'lecture.txt',
          },
        ],
      });

      const prompt = lastUserText(anthropic.messages.stream);
      expect(prompt).toContain('<file name="lecture.txt">');
      expect(prompt).toContain('Mitosis has four phases.');
    });

    it('injects Notion .zip export text into the prompt', async () => {
      const { anthropic, useCase } = buildUseCase('answer');

      await useCase.execute({
        user: FREE_USER,
        content: 'Cards please',
        conversationHistory: [],
        attachments: [
          {
            mimeType: ZIP_MIME,
            data: notionZip({
              'Cell Biology.html':
                '<html><body><h1>Ribosomes</h1><p>Synthesize proteins.</p></body></html>',
            }),
            fileName: 'notion-export.zip',
          },
        ],
      });

      const prompt = lastUserText(anthropic.messages.stream);
      expect(prompt).toContain('<file name="notion-export.zip">');
      expect(prompt).toContain('Ribosomes');
      expect(prompt).toContain('Synthesize proteins.');
    });

    it('injects .docx attachment text into the prompt', async () => {
      vi.spyOn(ConversionProcessPool.prototype, 'start').mockImplementation(
        () => undefined
      );
      vi.spyOn(ConversionProcessPool.prototype, 'runTask').mockResolvedValue(
        '<h1>Kinetics</h1><p>Rate of reaction.</p>'
      );
      onTestFinished(() => {
        vi.restoreAllMocks();
        resetConversionPoolForTesting();
      });
      const { anthropic, useCase } = buildUseCase('answer');

      await useCase.execute({
        user: FREE_USER,
        content: 'Explain',
        conversationHistory: [],
        attachments: [
          {
            mimeType: DOCX_MIME,
            data: notionZip({ 'word/document.xml': '<w:document/>' }),
            fileName: 'chem.docx',
          },
        ],
      });

      const prompt = lastUserText(anthropic.messages.stream);
      expect(prompt).toContain('<file name="chem.docx">');
      expect(prompt).toContain('Rate of reaction.');
    });

    it('refuses the message, before starting a conversation, when a .docx cannot be read', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(ConversionProcessPool.prototype, 'start').mockImplementation(
        () => undefined
      );
      vi.spyOn(ConversionProcessPool.prototype, 'runTask').mockRejectedValue(
        new ConversionChildCrashedError({
          exitCode: null,
          signal: 'SIGKILL',
          lastRssBytes: null,
          reason: 'conversion_process_crashed',
        })
      );
      onTestFinished(() => {
        vi.restoreAllMocks();
        resetConversionPoolForTesting();
      });
      const { anthropic, conversationsRepo, messagesRepo, useCase } =
        buildUseCase('answer');

      await expect(
        useCase.execute({
          user: FREE_USER,
          content: 'Explain',
          conversationHistory: [],
          attachments: [
            {
              mimeType: DOCX_MIME,
              data: notionZip({ 'word/document.xml': '<w:document/>' }),
              fileName: 'chem.docx',
            },
          ],
        })
      ).rejects.toBeInstanceOf(ChatAttachmentUnreadableError);
      expect(await conversationsRepo.listForUser(FREE_USER.owner)).toEqual([]);
      expect(
        await messagesRepo.listForConversation({
          userId: FREE_USER.owner,
          conversationId: 1,
        })
      ).toEqual([]);
      expect(anthropic.messages.stream).not.toHaveBeenCalled();
    });

    it('keeps a PDF as a native block while injecting a sibling .md as text', async () => {
      const { anthropic, useCase } = buildUseCase('answer');

      await useCase.execute({
        user: FREE_USER,
        content: 'Combine these',
        conversationHistory: [],
        attachments: [
          {
            mimeType: 'application/pdf',
            data: Buffer.from([0x25, 0x50, 0x44, 0x46]),
            fileName: 'slides.pdf',
          },
          {
            mimeType: MARKDOWN_MIME,
            data: Buffer.from('extra md notes', 'utf8'),
            fileName: 'notes.md',
          },
        ],
      });

      const callArg = anthropic.messages.stream.mock.calls[0][0];
      const lastMessage = callArg.messages[callArg.messages.length - 1];
      const docBlock = lastMessage.content.find(
        (block: { type: string }) => block.type === 'document'
      );
      expect(docBlock).toBeDefined();
      const prompt = lastUserText(anthropic.messages.stream);
      expect(prompt).toContain('extra md notes');
    });
  });

  describe('attachment memory across turns', () => {
    function historyText(stream: Mock, callIndex: number): string {
      const callArg = stream.mock.calls[callIndex][0];
      const priorMessages = callArg.messages.slice(0, -1);
      return priorMessages
        .map((m: { content: unknown }) =>
          typeof m.content === 'string' ? m.content : ''
        )
        .join('\n');
    }

    it('retains the attachment text on a follow-up turn in the same conversation', async () => {
      const { anthropic, useCase } = buildUseCase('answer');

      const first = await useCase.execute({
        user: FREE_USER,
        content: 'Make cards from this',
        conversationHistory: [],
        attachments: [
          {
            mimeType: MARKDOWN_MIME,
            data: Buffer.from(
              '# Photosynthesis\n\nConverts light to energy.',
              'utf8'
            ),
            fileName: 'bio.md',
          },
        ],
      });

      await useCase.execute({
        user: FREE_USER,
        content: 'What did it say about energy?',
        conversationHistory: [
          { role: 'user', content: 'Make cards from this' },
          { role: 'assistant', content: 'answer' },
        ],
        conversationId: first.conversationId,
      });

      const text = historyText(anthropic.messages.stream, 1);
      expect(text).toContain('<file name="bio.md">');
      expect(text).toContain('Converts light to energy.');
    });

    it('persists the extracted text separately, keeping the stored message content raw', async () => {
      const { messagesRepo, useCase } = buildUseCase('answer');

      const first = await useCase.execute({
        user: FREE_USER,
        content: 'Summarize this',
        conversationHistory: [],
        attachments: [
          {
            mimeType: MARKDOWN_MIME,
            data: Buffer.from('Krebs cycle produces ATP.', 'utf8'),
            fileName: 'notes.md',
          },
        ],
      });

      const persisted = await messagesRepo.listForConversation({
        userId: FREE_USER.owner,
        conversationId: first.conversationId,
      });
      const userMsg = persisted.find((m) => m.role === 'user');
      expect(userMsg?.content).toBe('Summarize this');
      expect(userMsg?.attachmentText).toContain('<file name="notes.md">');
      expect(userMsg?.attachmentText).toContain('Krebs cycle produces ATP.');
    });

    it('caps very large extracted text carried into later turns', async () => {
      const { anthropic, useCase } = buildUseCase('answer');
      const big = `${'A'.repeat(25_000)}ENDMARKER_XYZ`;

      const first = await useCase.execute({
        user: FREE_USER,
        content: 'Make cards',
        conversationHistory: [],
        attachments: [
          {
            mimeType: MARKDOWN_MIME,
            data: Buffer.from(big, 'utf8'),
            fileName: 'big.md',
          },
        ],
      });

      await useCase.execute({
        user: FREE_USER,
        content: 'More please',
        conversationHistory: [],
        conversationId: first.conversationId,
      });

      const text = historyText(anthropic.messages.stream, 1);
      expect(text).toContain('<file name="big.md">');
      expect(text).toContain('[…truncated]');
      expect(text).not.toContain('ENDMARKER_XYZ');
      expect(text.length).toBeLessThan(21_000);
    });

    it('refuses to regenerate a turn whose long text file was cut for history', async () => {
      const { anthropic, messagesRepo, conversationsRepo, useCase } =
        buildUseCase('answer');
      const big = `${'A'.repeat(25_000)}ENDMARKER_XYZ`;

      const first = await useCase.execute({
        user: FREE_USER,
        content: 'Make cards from the last paragraph',
        conversationHistory: [],
        attachments: [
          {
            mimeType: MARKDOWN_MIME,
            data: Buffer.from(big, 'utf8'),
            fileName: 'big.md',
          },
        ],
      });
      expect(lastUserText(anthropic.messages.stream)).toContain(
        'ENDMARKER_XYZ'
      );
      mirrorTurnsIntoConversation(messagesRepo, conversationsRepo);

      await expect(
        useCase.regenerate({
          user: FREE_USER,
          conversationId: first.conversationId,
          templateSlug: 'cloze',
        })
      ).rejects.toMatchObject({
        name: 'ChatAttachmentsNotReplayableError',
        reason: 'text_too_long',
      });

      expect(anthropic.messages.stream).toHaveBeenCalledTimes(1);
      const assistantTurns = messagesRepo
        .getAll()
        .filter((r) => r.role === 'assistant');
      expect(assistantTurns).toHaveLength(1);
    });

    it('refuses to regenerate when several short text files together were cut for history', async () => {
      const { anthropic, messagesRepo, conversationsRepo, useCase } =
        buildUseCase('answer');

      const first = await useCase.execute({
        user: FREE_USER,
        content: 'Make cards',
        conversationHistory: [],
        attachments: ['one.md', 'two.md'].map((fileName) => ({
          mimeType: MARKDOWN_MIME,
          data: Buffer.from('B'.repeat(12_000), 'utf8'),
          fileName,
        })),
      });
      mirrorTurnsIntoConversation(messagesRepo, conversationsRepo);

      await expect(
        useCase.regenerate({
          user: FREE_USER,
          conversationId: first.conversationId,
          templateSlug: 'cloze',
        })
      ).rejects.toMatchObject({
        name: 'ChatAttachmentsNotReplayableError',
        reason: 'text_too_long',
      });
      expect(anthropic.messages.stream).toHaveBeenCalledTimes(1);
    });

    it('regenerates a turn whose text is exactly at the history limit', async () => {
      const probe = buildUseCase('answer');
      const probeTurn = await probe.useCase.execute({
        user: FREE_USER,
        content: 'Make cards',
        conversationHistory: [],
        attachments: [
          {
            mimeType: MARKDOWN_MIME,
            data: Buffer.from('C', 'utf8'),
            fileName: 'edge.md',
          },
        ],
      });
      const probeText = (
        await probe.messagesRepo.listForConversation({
          userId: FREE_USER.owner,
          conversationId: probeTurn.conversationId,
        })
      ).find((m) => m.role === 'user')?.attachmentText;
      const wrapperLength = (probeText ?? '').length - 1;

      const { anthropic, messagesRepo, conversationsRepo, useCase } =
        buildUseCase('answer');
      const first = await useCase.execute({
        user: FREE_USER,
        content: 'Make cards',
        conversationHistory: [],
        attachments: [
          {
            mimeType: MARKDOWN_MIME,
            data: Buffer.from('C'.repeat(20_000 - wrapperLength), 'utf8'),
            fileName: 'edge.md',
          },
        ],
      });
      const stored = (
        await messagesRepo.listForConversation({
          userId: FREE_USER.owner,
          conversationId: first.conversationId,
        })
      ).find((m) => m.role === 'user')?.attachmentText;
      expect(stored?.length).toBe(20_000);
      mirrorTurnsIntoConversation(messagesRepo, conversationsRepo);

      await useCase.regenerate({
        user: FREE_USER,
        conversationId: first.conversationId,
        templateSlug: 'cloze',
      });

      expect(anthropic.messages.stream).toHaveBeenCalledTimes(2);
    });

    it('regenerates a turn whose short text file was kept whole', async () => {
      const { anthropic, messagesRepo, conversationsRepo, useCase } =
        buildUseCase('answer');

      const first = await useCase.execute({
        user: FREE_USER,
        content: 'Make cards',
        conversationHistory: [],
        attachments: [
          {
            mimeType: MARKDOWN_MIME,
            data: Buffer.from('Short notes. ENDMARKER_XYZ', 'utf8'),
            fileName: 'short.md',
          },
        ],
      });
      mirrorTurnsIntoConversation(messagesRepo, conversationsRepo);

      await useCase.regenerate({
        user: FREE_USER,
        conversationId: first.conversationId,
        templateSlug: 'cloze',
      });

      const regenerateCall = anthropic.messages.stream.mock.calls[1][0];
      const finalUser =
        regenerateCall.messages[regenerateCall.messages.length - 1];
      expect(finalUser.role).toBe('user');
      expect(finalUser.content).toContain('ENDMARKER_XYZ');
      expect(finalUser.content).toContain('Make cards');
    });
  });

  describe('system prompt caching', () => {
    it('passes system as an array with a cache_control ephemeral block', async () => {
      const { anthropic, useCase } = buildUseCase('answer');

      await useCase.execute({
        user: FREE_USER,
        content: 'question',
        conversationHistory: [],
      });

      const callArg = anthropic.messages.stream.mock.calls[0][0];
      expect(Array.isArray(callArg.system)).toBe(true);
      expect(callArg.system).toHaveLength(1);
      expect(callArg.system[0]).toMatchObject({
        type: 'text',
        cache_control: { type: 'ephemeral' },
      });
    });
  });

  describe('MCQ emission', () => {
    const MCQ_RESPONSE_TEXT = `Here you go:
\`\`\`json
[{"front":"Which enzyme breaks down starch?","options":["Lipase","Amylase","Protease","Lactase"],"correct_index":1,"rationale":"Amylase hydrolyses starch."}]
\`\`\``;

    it('extracts an MCQ card for a paying user', async () => {
      const { useCase } = buildUseCase(MCQ_RESPONSE_TEXT);
      const result = await useCase.execute({
        user: PATREON_USER,
        content: 'quiz me',
        conversationHistory: [],
      });
      expect(result.cards).toHaveLength(1);
      expect(result.cards![0]).toMatchObject({
        front: 'Which enzyme breaks down starch?',
        options: ['Lipase', 'Amylase', 'Protease', 'Lactase'],
        correctIndex: 1,
        rationale: 'Amylase hydrolyses starch.',
      });
    });

    it('extracts an MCQ card for a free user', async () => {
      const { useCase } = buildUseCase(MCQ_RESPONSE_TEXT);
      const result = await useCase.execute({
        user: FREE_USER,
        content: 'quiz me',
        conversationHistory: [],
      });
      expect(result.cards).toHaveLength(1);
      expect(result.cards![0]).toMatchObject({
        options: ['Lipase', 'Amylase', 'Protease', 'Lactase'],
        correctIndex: 1,
      });
    });

    it('drops malformed MCQ (3 options) and keeps surrounding valid cards', async () => {
      const mixed = `\`\`\`json
[{"front":"valid q","back":"valid a"},{"front":"bad mcq","options":["A","B","C"],"correct_index":0}]
\`\`\``;
      const { useCase } = buildUseCase(mixed);
      const result = await useCase.execute({
        user: PATREON_USER,
        content: 'mixed',
        conversationHistory: [],
      });
      expect(result.cards).toHaveLength(1);
      expect(result.cards![0]).toMatchObject({
        front: 'valid q',
        back: 'valid a',
      });
    });

    it('adds MCQ instructions to the system prompt for paying users', async () => {
      const { anthropic, useCase } = buildUseCase('reply');
      await useCase.execute({
        user: PATREON_USER,
        content: 'q',
        conversationHistory: [],
      });
      const callArg = anthropic.messages.stream.mock.calls[0][0];
      expect(callArg.system[0].text).toMatch(/correct_index/);
    });

    it('teaches correct ruby markup in the system prompt (furigana prod failure)', async () => {
      const { anthropic, useCase } = buildUseCase('reply');
      await useCase.execute({
        user: FREE_USER,
        content: 'q',
        conversationHistory: [],
      });
      const callArg = anthropic.messages.stream.mock.calls[0][0];
      expect(callArg.system[0].text).toContain('<ruby>三<rt>さん</rt></ruby>');
    });

    it('adds MCQ instructions to the system prompt for free users too', async () => {
      const { anthropic, useCase } = buildUseCase('reply');
      await useCase.execute({
        user: FREE_USER,
        content: 'q',
        conversationHistory: [],
      });
      const callArg = anthropic.messages.stream.mock.calls[0][0];
      expect(callArg.system[0].text).toMatch(/correct_index/);
    });
  });

  describe('MCQ structured output (templateSlug=mcq)', () => {
    function mcqToolBlock(input: unknown) {
      return { type: 'tool_use', name: 'emit_mcq_cards', input };
    }

    it('forces the MCQ tool with tool_choice when templateSlug is mcq', async () => {
      const { anthropic, useCase } = buildUseCaseWithBlocks([
        mcqToolBlock({
          cards: [
            {
              front: 'Capital of Albania?',
              options: ['Tirana', 'Durrës', 'Vlorë', 'Shkodër'],
              correct_index: 0,
              rationale: 'Tirana is the capital.',
            },
          ],
        }),
      ]);

      await useCase.execute({
        user: FREE_USER,
        content: '10 facts about Albania',
        conversationHistory: [],
        templateSlug: 'mcq',
      });

      const callArg = anthropic.messages.stream.mock.calls[0][0];
      expect(callArg.tools).toEqual([
        expect.objectContaining({ name: 'emit_mcq_cards' }),
        expect.objectContaining({ name: 'reply_without_cards' }),
      ]);
      expect(callArg.tool_choice).toEqual({ type: 'any' });
    });

    it('surfaces a reply_without_cards clarification as a normal reply', async () => {
      const { messagesRepo, useCase } = buildUseCaseWithBlocks([
        {
          type: 'tool_use',
          name: 'reply_without_cards',
          input: {
            message:
              'Your file did not come through — attach it again and I will make the quiz.',
          },
        },
      ]);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'make a quiz from my file',
        conversationHistory: [],
        templateSlug: 'mcq',
      });

      expect(result.cards).toBeUndefined();
      expect(result.content).toBe(
        'Your file did not come through — attach it again and I will make the quiz.'
      );
      const persisted = await messagesRepo.listForConversation({
        userId: FREE_USER.owner,
        conversationId: result.conversationId,
      });
      const assistantTurn = persisted.find((m) => m.role === 'assistant');
      expect(assistantTurn?.content).toBe(
        'Your file did not come through — attach it again and I will make the quiz.'
      );
    });

    it('raises max_tokens on the MCQ tool path so structured output is not truncated', async () => {
      const { anthropic, useCase } = buildUseCaseWithBlocks([
        mcqToolBlock({
          cards: [
            {
              front: 'Capital of Albania?',
              options: ['Tirana', 'Durrës', 'Vlorë', 'Shkodër'],
              correct_index: 0,
            },
          ],
        }),
      ]);

      await useCase.execute({
        user: FREE_USER,
        content: 'make mcq cards',
        conversationHistory: [],
        templateSlug: 'mcq',
      });

      const callArg = anthropic.messages.stream.mock.calls[0][0];
      expect(callArg.max_tokens).toBe(16384);
    });

    it('keeps the default max_tokens for non-MCQ templates', async () => {
      const { anthropic, useCase } = buildUseCase('a basic reply');

      await useCase.execute({
        user: FREE_USER,
        content: 'hello',
        conversationHistory: [],
        templateSlug: 'basic',
      });

      const callArg = anthropic.messages.stream.mock.calls[0][0];
      expect(callArg.max_tokens).toBe(8192);
    });

    it('extracts MCQ cards from the tool_use block for templateSlug=mcq', async () => {
      const { useCase } = buildUseCaseWithBlocks([
        mcqToolBlock({
          cards: [
            {
              front: 'Capital of Albania?',
              options: ['Tirana', 'Durrës', 'Vlorë', 'Shkodër'],
              correct_index: 0,
              rationale: 'Tirana is the capital.',
            },
            {
              front: 'Albanian currency?',
              options: ['Lek', 'Euro', 'Dinar', 'Lev'],
              correct_index: 0,
            },
          ],
        }),
      ]);

      const result = await useCase.execute({
        user: FREE_USER,
        content: '10 facts about Albania',
        conversationHistory: [],
        templateSlug: 'mcq',
      });

      expect(result.cards).toHaveLength(2);
      expect(result.cards![0]).toMatchObject({
        front: 'Capital of Albania?',
        options: ['Tirana', 'Durrës', 'Vlorë', 'Shkodër'],
        correctIndex: 0,
        rationale: 'Tirana is the capital.',
      });
      expect(result.cards![1]).toMatchObject({
        front: 'Albanian currency?',
        correctIndex: 0,
      });
    });

    it('blanks cloze markers in the MCQ stem without revealing the answer', async () => {
      const { useCase } = buildUseCaseWithBlocks([
        mcqToolBlock({
          cards: [
            {
              front:
                'Spring Boot uses {{c1::auto-configuration}} to detect deps.',
              options: [
                'auto-configuration',
                'reflection',
                'a build plugin',
                'manual wiring',
              ],
              correct_index: 0,
              rationale: 'Auto-configuration wires beans from the classpath.',
            },
          ],
        }),
      ]);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'switch to multiple choice',
        conversationHistory: [],
        templateSlug: 'mcq',
      });

      const card = result.cards![0];
      expect(card.front).not.toContain('{{c');
      expect(card.front).not.toContain('auto-configuration');
      expect(card.front).toContain('_____');
      expect(card.options).toEqual([
        'auto-configuration',
        'reflection',
        'a build plugin',
        'manual wiring',
      ]);
      expect(card.correctIndex).toBe(0);
    });

    it('leaves a clean MCQ stem untouched', async () => {
      const { useCase } = buildUseCaseWithBlocks([
        mcqToolBlock({
          cards: [
            {
              front: 'Capital of Albania?',
              options: ['Tirana', 'Durrës', 'Vlorë', 'Shkodër'],
              correct_index: 0,
            },
          ],
        }),
      ]);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'quiz me',
        conversationHistory: [],
        templateSlug: 'mcq',
      });

      expect(result.cards![0].front).toBe('Capital of Albania?');
    });

    it('persists MCQ cards as a JSON code block that extractCards recovers on reload', async () => {
      const { messagesRepo, useCase } = buildUseCaseWithBlocks([
        { type: 'text', text: 'Here are your quiz cards:\nDeck: Albania' },
        mcqToolBlock({
          cards: [
            {
              front: 'Capital of Albania?',
              options: ['Tirana', 'Durrës', 'Vlorë', 'Shkodër'],
              correct_index: 0,
              rationale: 'Tirana is the capital.',
            },
          ],
        }),
      ]);

      const { conversationId, deckName, contentBefore } = await useCase.execute(
        {
          user: FREE_USER,
          content: 'quiz me on Albania',
          conversationHistory: [],
          templateSlug: 'mcq',
        }
      );
      expect(deckName).toBe('Albania');
      expect(contentBefore).toBe('Here are your quiz cards:');

      const persisted = await messagesRepo.findLatestAssistantInConversation({
        userId: FREE_USER.owner,
        conversationId,
      });
      const recovered = extractCards(persisted!.content, true);
      expect(recovered.cards).toEqual([
        {
          front: 'Capital of Albania?',
          back: '',
          options: ['Tirana', 'Durrës', 'Vlorë', 'Shkodër'],
          correctIndex: 0,
          rationale: 'Tirana is the capital.',
        },
      ]);
    });

    it('round-trips MCQ cards through persistence and conversation hydration', async () => {
      const conversationsRepo = new InMemoryConversationsRepository();
      const messagesRepo = new InMemoryChatMessagesRepository();
      const anthropic = buildAnthropicMockWithBlocks([
        mcqToolBlock({
          cards: [
            {
              front: 'Albanian currency?',
              options: ['Lek', 'Euro', 'Dinar', 'Lev'],
              correct_index: 0,
            },
          ],
        }),
      ]);
      const chatUseCase = new ChatUseCase(
        messagesRepo,
        conversationsRepo,
        anthropic as never
      );

      const { conversationId, content } = await chatUseCase.execute({
        user: FREE_USER,
        content: 'quiz me',
        conversationHistory: [],
        templateSlug: 'mcq',
      });

      conversationsRepo.recordMessage({
        userId: FREE_USER.owner,
        conversationId,
        role: 'assistant',
        content,
      });

      const conversationsUseCase = new ConversationsUseCase(conversationsRepo);
      const view = await conversationsUseCase.get({
        userId: FREE_USER.owner,
        conversationId,
      });
      const assistant = view?.messages.find((m) => m.role === 'assistant');
      expect(assistant?.cards).toEqual([
        {
          front: 'Albanian currency?',
          back: '',
          options: ['Lek', 'Euro', 'Dinar', 'Lev'],
          correctIndex: 0,
        },
      ]);
    });

    it('throws McqExtractionFailedError when the model returns prose and no tool call', async () => {
      const { useCase } = buildUseCaseWithBlocks([
        { type: 'text', text: 'Here are 10 facts about Albania...' },
      ]);

      await expect(
        useCase.execute({
          user: FREE_USER,
          content: '10 facts about Albania',
          conversationHistory: [],
          templateSlug: 'mcq',
        })
      ).rejects.toBeInstanceOf(McqExtractionFailedError);
    });

    it('throws McqExtractionFailedError when the tool emits malformed MCQ cards', async () => {
      const { useCase } = buildUseCaseWithBlocks([
        mcqToolBlock({
          cards: [{ front: 'bad', options: ['A', 'B', 'C'], correct_index: 0 }],
        }),
      ]);

      await expect(
        useCase.execute({
          user: FREE_USER,
          content: 'quiz me',
          conversationHistory: [],
          templateSlug: 'mcq',
        })
      ).rejects.toBeInstanceOf(McqExtractionFailedError);
    });

    it('does not force the MCQ tool for non-mcq templates', async () => {
      const { anthropic, useCase } = buildUseCase('plain answer');

      await useCase.execute({
        user: FREE_USER,
        content: 'question',
        conversationHistory: [],
        templateSlug: 'basic',
      });

      const callArg = anthropic.messages.stream.mock.calls[0][0];
      expect(callArg.tools).toBeUndefined();
      expect(callArg.tool_choice).toBeUndefined();
    });

    it('does not force the MCQ tool for a patreon user on the basic template', async () => {
      const { anthropic, useCase } = buildUseCase('plain answer');

      await useCase.execute({
        user: PATREON_USER,
        content: 'question',
        conversationHistory: [],
        templateSlug: 'basic',
      });

      const callArg = anthropic.messages.stream.mock.calls[0][0];
      expect(callArg.tool_choice).toBeUndefined();
    });
  });

  describe('template slug routing', () => {
    it('adds cloze suffix to system prompt when templateSlug is cloze', async () => {
      const { anthropic, useCase } = buildUseCase('answer');
      await useCase.execute({
        user: FREE_USER,
        content: 'question',
        conversationHistory: [],
        templateSlug: 'cloze',
      });
      const callArg = anthropic.messages.stream.mock.calls[0][0];
      expect(callArg.system[0].text).toMatch(/cloze/i);
      expect(callArg.system[0].text).toMatch(/\{\{c1::/);
    });

    it('adds basic-and-reversed suffix to system prompt when templateSlug is basic-and-reversed', async () => {
      const { anthropic, useCase } = buildUseCase('answer');
      await useCase.execute({
        user: FREE_USER,
        content: 'question',
        conversationHistory: [],
        templateSlug: 'basic-and-reversed',
      });
      const callArg = anthropic.messages.stream.mock.calls[0][0];
      expect(callArg.system[0].text).toMatch(/both directions/i);
    });

    it('does not add any suffix for basic template', async () => {
      const { anthropic, useCase } = buildUseCase('answer');
      const baseLen = (
        await (() => {
          const uc = buildUseCase('answer');
          return uc.anthropic.messages.stream.mock.calls;
        })()
      ).length;
      await useCase.execute({
        user: FREE_USER,
        content: 'question',
        conversationHistory: [],
        templateSlug: 'basic',
      });
      const callArg = anthropic.messages.stream.mock.calls[0][0];
      expect(callArg.system[0].text).not.toMatch(/both directions/i);
      expect(callArg.system[0].text).not.toMatch(/cloze only/i);
    });

    it('falls back to basic when templateSlug is unknown', async () => {
      const { anthropic, useCase } = buildUseCase('answer');
      await useCase.execute({
        user: FREE_USER,
        content: 'question',
        conversationHistory: [],
        templateSlug: 'image-occlusion',
      });
      const callArg = anthropic.messages.stream.mock.calls[0][0];
      expect(callArg.system[0].text).not.toMatch(/both directions/i);
      expect(callArg.system[0].text).not.toMatch(/cloze only/i);
    });
  });

  describe('rewriteAssistantContentWithTaggedCards', () => {
    it.each([
      'Use ```x``` here.',
      '```x``` is inline.',
      'Markdown fence example:\n\n    ~~~',
      'Unclosed example:\n\n    ~~~js\n    [{"front":"key","back":"value"}]',
      'Opening delimiter:\n\n    ~~~js\n',
      'Example:\n\n\t```js',
    ])('reopens and tags a quiz following %s', (intro) => {
      const card = {
        front: 'Which starts a code fence?',
        back: '',
        options: ['---', '%%%', '~~~sample~~~', '```'],
        correctIndex: 3,
      };
      const saved = embedMcqCardsAsJsonBlock(intro + '\nDeck: Markdown', [
        card,
      ]);
      expect(extractCards(saved, true).cards).toEqual([card]);
      const tagged = { ...card, tags: ['markdown'] };
      expect(
        extractCards(
          rewriteAssistantContentWithTaggedCards(saved, [tagged]),
          true
        ).cards
      ).toEqual([tagged]);
    });

    it('keeps leading spaces on a raw deck separate from indented examples', () => {
      const card = { front: 'First letter?', back: 'A' };
      expect(
        extractCards('Deck: Letters\n    ' + JSON.stringify([card])).cards
      ).toEqual([card]);
    });

    it.each([
      [
        'Example:\n\n    ~~~js\n    let n = 1\n    ~~~\n\nDeck: Letters\n    ',
        '',
      ],
      ['Deck: Letters\n    ~~~json\n    ', '\n    ~~~'],
      ['Deck: Letters\n    ```json\n    ', '\n    ```'],
    ])(
      'tags the deck following an indented example or marker %s',
      (prefix, suffix) => {
        const card = { front: 'First letter?', back: 'A' };
        const saved = prefix + JSON.stringify([card]) + suffix;
        const tagged = { ...card, tags: ['letters'] };
        expect(extractCards(saved, true).cards).toEqual([card]);
        expect(rewriteAssistantContentWithTaggedCards(saved, [tagged])).toBe(
          prefix + JSON.stringify([tagged]) + suffix
        );
      }
    );

    it('leaves an indented JSON example alone when reading and tagging a deck', () => {
      const intro =
        'Example:\n\n    ~~~json\n    [{"front":"key","back":"value"}]\n    ~~~\n\nDeck: Letters';
      const basic = { front: 'First letter?', back: 'A' };
      const quiz = {
        front: basic.front,
        back: '',
        options: ['A', 'B', 'C', 'D'],
        correctIndex: 0,
      };
      const fenced = (card: ChatCard) =>
        intro + '\n~~~json\n' + JSON.stringify([card]) + '\n~~~';
      for (const card of [basic, quiz]) {
        const saved =
          card === basic
            ? fenced(basic)
            : embedMcqCardsAsJsonBlock(intro, [quiz]);
        const tagged = { ...card, tags: ['letters'] };
        expect(extractCards(saved, true).cards).toEqual([card]);
        expect(rewriteAssistantContentWithTaggedCards(saved, [tagged])).toBe(
          card === basic
            ? fenced(tagged)
            : embedMcqCardsAsJsonBlock(intro, [tagged])
        );
      }
    });

    it('leaves unrelated JSON and ordinary code alone', () => {
      const code =
        '```json\n[{"color":"red"}]\n```\n```js\n[{"front":"key","back":"value"}]\n```';
      expect(extractCards(code, true).cards).toBeUndefined();
      expect(
        rewriteAssistantContentWithTaggedCards(code, [
          { front: 'key', back: 'value', tags: ['tag'] },
        ])
      ).toBe(code);
    });

    it.each([
      ['````', '````'],
      ['````', '`````'],
      ['~~~', '~~~'],
      ['    ~~~', '    ~~~'],
    ])(
      'never mistakes an example in %s fences for the following quiz',
      (opening, closing) => {
        const example =
          opening +
          'js\n' +
          (opening.startsWith('    ') ? '    ' : '') +
          '[{"front":"key","back":"value"}]\n' +
          closing;
        expect(extractCards(example, true).cards).toBeUndefined();
        const card = {
          front: 'First letter?',
          back: '',
          options: ['A', 'B', 'C', 'D'],
          correctIndex: 0,
        };
        const saved = embedMcqCardsAsJsonBlock(example, [card]);
        const tagged = { ...card, tags: ['letters'] };
        expect(extractCards(saved, true).cards).toEqual([card]);
        expect(rewriteAssistantContentWithTaggedCards(saved, [tagged])).toBe(
          embedMcqCardsAsJsonBlock(example, [tagged])
        );
      }
    );

    it('preserves surrounding code and writes tagged raw MCQs in the same shape as fenced cards', () => {
      const code = '```json\n{"color":"red"}\n```';
      const card = {
        front: 'First letter?',
        back: '',
        options: ['A', 'B', 'C', 'D'],
        correctIndex: 0,
      };
      const tagged = { ...card, tags: ['alphabet'] };
      const after = rewriteAssistantContentWithTaggedCards(
        `${code}\nDeck: Letters\n${JSON.stringify([card])}\nEnd.`,
        [tagged]
      );
      expect(after).toContain('"correct_index":0');
      expect(after).not.toContain('"correctIndex"');
      expect(extractCards(after, true)).toEqual({
        cards: [tagged],
        deckName: 'Letters',
        contentBefore: code,
        contentAfter: 'End.',
      });
    });

    it('replaces the JSON fence body while preserving surrounding prose', () => {
      const before =
        'Here you go:\n\n```json\n[{"front":"q","back":"a"}]\n```\n\nLet me know.';
      const tagged = [{ front: 'q', back: 'a', tags: ['x', 'y'] }];
      const after = rewriteAssistantContentWithTaggedCards(before, tagged);
      expect(after).toContain('Here you go:');
      expect(after).toContain('Let me know.');
      expect(after).toContain('"tags":["x","y"]');
      expect(after.indexOf('```json')).toBeGreaterThanOrEqual(0);
    });

    it('returns content unchanged when there is no JSON block', () => {
      const before = 'No cards in this message.';
      const after = rewriteAssistantContentWithTaggedCards(before, [
        { front: 'q', back: 'a', tags: ['x'] },
      ]);
      expect(after).toBe(before);
    });
  });

  describe('regenerate', () => {
    async function seedConversation(
      messagesRepo: InMemoryChatMessagesRepository,
      conversationsRepo: InMemoryConversationsRepository,
      userId: number
    ) {
      const conversationId = await conversationsRepo.create({
        userId,
        title: 'Seeded',
      });
      const turns: Array<{ role: 'user' | 'assistant'; content: string }> = [
        { role: 'user', content: 'first prompt' },
        { role: 'assistant', content: 'old assistant reply' },
      ];
      for (const turn of turns) {
        await messagesRepo.insert({
          userId,
          conversationId,
          role: turn.role,
          content: turn.content,
        });
        conversationsRepo.recordMessage({
          userId,
          conversationId,
          role: turn.role,
          content: turn.content,
        });
      }
      return conversationId;
    }

    it('checks the AI budget before deleting the previous reply', async () => {
      const { anthropic, messagesRepo, conversationsRepo, useCase } =
        buildUseCase('unused');
      const conversationId = await seedConversation(
        messagesRepo,
        conversationsRepo,
        PATREON_USER.owner
      );
      spendEveryCredit();

      await expect(
        useCase.regenerate({
          user: PATREON_USER,
          conversationId,
          templateSlug: null,
        })
      ).rejects.toBeInstanceOf(AiCreditsExhaustedError);

      const assistantContents = messagesRepo
        .getAll()
        .filter(
          (r) => r.conversation_id === conversationId && r.role === 'assistant'
        )
        .map((r) => r.content);
      expect(assistantContents).toEqual(['old assistant reply']);
      expect(anthropic.messages.stream).not.toHaveBeenCalled();
      expect(aiBudgetEdge.balanceReads).toBe(1);
    });

    it('deletes the last assistant message and streams a fresh turn', async () => {
      const { messagesRepo, conversationsRepo, useCase } = buildUseCase(
        'new assistant reply'
      );
      const conversationId = await seedConversation(
        messagesRepo,
        conversationsRepo,
        PATREON_USER.owner
      );

      const result = await useCase.regenerate({
        user: PATREON_USER,
        conversationId,
        templateSlug: 'cloze',
      });

      expect(result.content).toBe('new assistant reply');
      expect(result.conversationId).toBe(conversationId);

      const remaining = messagesRepo
        .getAll()
        .filter((r) => r.conversation_id === conversationId);
      const assistantContents = remaining
        .filter((r) => r.role === 'assistant')
        .map((r) => r.content);
      expect(assistantContents).toEqual(['new assistant reply']);
    });

    function savedTranscript(
      messagesRepo: InMemoryChatMessagesRepository,
      conversationId: number
    ) {
      return messagesRepo
        .getAll()
        .filter((r) => r.conversation_id === conversationId)
        .map((r) => ({ role: r.role, content: r.content }));
    }

    const ORIGINAL_TRANSCRIPT = [
      { role: 'user', content: 'first prompt' },
      { role: 'assistant', content: 'old assistant reply' },
    ];

    it('keeps the previous reply when the replacement stream fails', async () => {
      const { messagesRepo, conversationsRepo, anthropic, useCase } =
        buildUseCase('unused');
      anthropic.messages.stream.mockReturnValue({
        on: vi.fn().mockReturnThis(),
        finalMessage: vi.fn().mockRejectedValue(new Error('stream dropped')),
      });
      const conversationId = await seedConversation(
        messagesRepo,
        conversationsRepo,
        PATREON_USER.owner
      );

      await expect(
        useCase.regenerate({
          user: PATREON_USER,
          conversationId,
          templateSlug: 'cloze',
        })
      ).rejects.toThrow('stream dropped');

      expect(savedTranscript(messagesRepo, conversationId)).toEqual(
        ORIGINAL_TRANSCRIPT
      );
    });

    it('keeps the previous reply when the MCQ replacement is invalid', async () => {
      const { messagesRepo, conversationsRepo, useCase } =
        buildUseCaseWithBlocks([{ type: 'text', text: 'no tool call' }]);
      const conversationId = await seedConversation(
        messagesRepo,
        conversationsRepo,
        PATREON_USER.owner
      );

      await expect(
        useCase.regenerate({
          user: PATREON_USER,
          conversationId,
          templateSlug: 'mcq',
        })
      ).rejects.toBeInstanceOf(McqExtractionFailedError);

      expect(savedTranscript(messagesRepo, conversationId)).toEqual(
        ORIGINAL_TRANSCRIPT
      );
    });

    it('keeps the previous reply when saving the replacement fails', async () => {
      const { messagesRepo, conversationsRepo, useCase } = buildUseCase(
        'new assistant reply'
      );
      const conversationId = await seedConversation(
        messagesRepo,
        conversationsRepo,
        PATREON_USER.owner
      );
      const insert = messagesRepo.insert.bind(messagesRepo);
      vi.spyOn(messagesRepo, 'insert').mockImplementation(async (row) => {
        if (row.role === 'assistant') throw new Error('write failed');
        return insert(row);
      });

      await expect(
        useCase.regenerate({
          user: PATREON_USER,
          conversationId,
          templateSlug: 'cloze',
        })
      ).rejects.toThrow('write failed');

      expect(savedTranscript(messagesRepo, conversationId)).toEqual(
        ORIGINAL_TRANSCRIPT
      );
    });

    it('refuses to replace an earlier deck when the latest message has no reply', async () => {
      const { messagesRepo, conversationsRepo, anthropic, useCase } =
        buildUseCase('new assistant reply');
      const conversationId = await seedConversation(
        messagesRepo,
        conversationsRepo,
        PATREON_USER.owner
      );
      const followUp = {
        role: 'user' as const,
        content: 'unanswered follow-up',
      };
      await messagesRepo.insert({
        userId: PATREON_USER.owner,
        conversationId,
        ...followUp,
      });
      conversationsRepo.recordMessage({
        userId: PATREON_USER.owner,
        conversationId,
        ...followUp,
      });

      await expect(
        useCase.regenerate({
          user: PATREON_USER,
          conversationId,
          templateSlug: 'cloze',
        })
      ).rejects.toBeInstanceOf(ChatRegenerateUnansweredTurnError);

      expect(anthropic.messages.stream).not.toHaveBeenCalled();
      expect(savedTranscript(messagesRepo, conversationId)).toEqual([
        ...ORIGINAL_TRANSCRIPT,
        followUp,
      ]);
    });

    it('leaves the prior user message untouched', async () => {
      const { messagesRepo, conversationsRepo, useCase } =
        buildUseCase('regenerated');
      const conversationId = await seedConversation(
        messagesRepo,
        conversationsRepo,
        PATREON_USER.owner
      );

      await useCase.regenerate({
        user: PATREON_USER,
        conversationId,
        templateSlug: null,
      });

      const userMessages = messagesRepo
        .getAll()
        .filter(
          (r) => r.conversation_id === conversationId && r.role === 'user'
        );
      expect(userMessages.map((r) => r.content)).toEqual(['first prompt']);
    });

    it('passes the regenerate templateSlug to the model prompt, not the stored default', async () => {
      const { messagesRepo, conversationsRepo, anthropic, useCase } =
        buildUseCase('regenerated');
      const conversationId = await seedConversation(
        messagesRepo,
        conversationsRepo,
        PATREON_USER.owner
      );

      await useCase.regenerate({
        user: PATREON_USER,
        conversationId,
        templateSlug: 'cloze',
      });

      const callArg = anthropic.messages.stream.mock.calls[0][0];
      expect(callArg.system[0].text).toMatch(/cloze deletion/i);
    });

    it('throws ChatConversationNotFoundError for an unknown conversation', async () => {
      const { useCase } = buildUseCase('x');
      await expect(
        useCase.regenerate({
          user: PATREON_USER,
          conversationId: 999,
          templateSlug: null,
        })
      ).rejects.toBeInstanceOf(ChatConversationNotFoundError);
    });

    it('regenerates regardless of how many messages the user has sent', async () => {
      const { messagesRepo, conversationsRepo, anthropic, useCase } =
        buildUseCase('fresh reply');
      const conversationId = await seedConversation(
        messagesRepo,
        conversationsRepo,
        FREE_USER.owner
      );
      for (let i = 0; i < 20; i++) {
        await messagesRepo.insert({
          userId: FREE_USER.owner,
          conversationId,
          role: 'user',
          content: `filler ${i}`,
        });
      }

      const result = await useCase.regenerate({
        user: FREE_USER,
        conversationId,
        templateSlug: null,
      });

      expect(result.content).toBe('fresh reply');
      expect(anthropic.messages.stream).toHaveBeenCalledTimes(1);
    });
  });
});

describe('regenerate with attachments', () => {
  async function seedTurn(
    messagesRepo: InMemoryChatMessagesRepository,
    conversationsRepo: InMemoryConversationsRepository,
    userTurn: {
      content: string;
      attachmentText?: string | null;
      hadBinaryAttachments?: boolean;
    }
  ) {
    const conversationId = await conversationsRepo.create({
      userId: PATREON_USER.owner,
      title: 'Seeded',
    });
    const turns = [
      { role: 'user' as const, ...userTurn },
      { role: 'assistant' as const, content: 'old assistant reply' },
    ];
    for (const turn of turns) {
      await messagesRepo.insert({
        userId: PATREON_USER.owner,
        conversationId,
        ...turn,
      });
      conversationsRepo.recordMessage({
        userId: PATREON_USER.owner,
        conversationId,
        ...turn,
      });
    }
    return conversationId;
  }

  it('refuses to regenerate a turn that carried a binary attachment', async () => {
    const { messagesRepo, conversationsRepo, useCase } = buildUseCase('fresh');
    const conversationId = await seedTurn(messagesRepo, conversationsRepo, {
      content: 'Create flashcards from the attached file.',
      hadBinaryAttachments: true,
    });

    await expect(
      useCase.regenerate({ user: PATREON_USER, conversationId })
    ).rejects.toBeInstanceOf(ChatAttachmentsNotReplayableError);

    const assistantContents = messagesRepo
      .getAll()
      .filter((r) => r.role === 'assistant')
      .map((r) => r.content);
    expect(assistantContents).toEqual(['old assistant reply']);
  });

  it('folds stored attachment text into the replayed turn', async () => {
    const { messagesRepo, conversationsRepo, anthropic, useCase } =
      buildUseCase('fresh');
    const conversationId = await seedTurn(messagesRepo, conversationsRepo, {
      content: 'Make cards from my notes',
      attachmentText: '<file name="notes.md">Mitochondria are…</file>',
    });

    await useCase.regenerate({ user: PATREON_USER, conversationId });

    const callArg = anthropic.messages.stream.mock.calls[0][0];
    const lastMessage = callArg.messages[callArg.messages.length - 1];
    expect(lastMessage.role).toBe('user');
    expect(lastMessage.content).toContain('Mitochondria are…');
    expect(lastMessage.content).toContain('Make cards from my notes');
  });

  it('marks the user turn when a binary attachment is sent', async () => {
    const { messagesRepo, useCase } = buildUseCase('ok');
    await useCase.execute({
      user: PATREON_USER,
      content: 'make cards',
      conversationHistory: [],
      attachments: [
        {
          mimeType: 'application/pdf',
          data: Buffer.from('%PDF-1.4'),
          fileName: 'notes.pdf',
        },
      ],
    });

    const userRow = messagesRepo.getAll().find((r) => r.role === 'user');
    expect(userRow?.had_binary_attachments).toBe(true);
  });

  it('does not mark a text attachment as binary', async () => {
    const { messagesRepo, useCase } = buildUseCase('ok');
    await useCase.execute({
      user: PATREON_USER,
      content: 'make cards',
      conversationHistory: [],
      attachments: [
        {
          mimeType: 'text/markdown',
          data: Buffer.from('# Notes\nMitochondria'),
          fileName: 'notes.md',
        },
      ],
    });

    const userRow = messagesRepo.getAll().find((r) => r.role === 'user');
    expect(userRow?.had_binary_attachments).toBe(false);
  });
});

describe('typed format requests override the template default', () => {
  const MCQ_JSON =
    '```json\n[{"front": "Capital of Norway?", "options": ["Bergen", "Oslo", "Trondheim", "Stavanger"], "correct_index": 1}]\n```';

  it('parses MCQ cards for a free user who asked for them in text', async () => {
    const { useCase } = buildUseCase(`Here you go:\n${MCQ_JSON}`);

    const result = await useCase.execute({
      user: FREE_USER,
      content: 'make mcq cards about Norway',
      conversationHistory: [],
      templateSlug: 'basic',
    });

    expect(result.cards).toEqual([
      expect.objectContaining({
        front: 'Capital of Norway?',
        options: ['Bergen', 'Oslo', 'Trondheim', 'Stavanger'],
        correctIndex: 1,
      }),
    ]);
  });

  it('gives free users the MCQ format spec in the system prompt', async () => {
    const { anthropic, useCase } = buildUseCase('answer');

    await useCase.execute({
      user: FREE_USER,
      content: 'question',
      conversationHistory: [],
      templateSlug: 'basic',
    });

    const callArg = anthropic.messages.stream.mock.calls[0][0];
    expect(callArg.system[0].text).toContain('correct_index');
  });

  it('keeps cloze cards when the model declares Format: cloze on a basic template', async () => {
    const { useCase } = buildUseCase(
      'Deck: Chemistry\nFormat: cloze\n```json\n[{"front": "Water is {{c1::H2O}}.", "back": ""}]\n```'
    );

    const result = await useCase.execute({
      user: FREE_USER,
      content: 'give me fill-in-the-blank cards',
      conversationHistory: [],
      templateSlug: 'basic',
    });

    expect(result.cards).toEqual([
      { front: 'Water is {{c1::H2O}}.', back: '' },
    ]);
    expect(result.contentBefore ?? '').not.toMatch(/Format:/);
    expect(result.deckName).toBe('Chemistry');
  });

  it('keeps cloze cards when the user asked for cloze even without a declaration', async () => {
    const { useCase } = buildUseCase(
      '```json\n[{"front": "Water is {{c1::H2O}}.", "back": ""}]\n```'
    );

    const result = await useCase.execute({
      user: FREE_USER,
      content: 'cloze cards please',
      conversationHistory: [],
      templateSlug: 'basic',
    });

    expect(result.cards).toEqual([
      { front: 'Water is {{c1::H2O}}.', back: '' },
    ]);
  });

  it('still normalizes stray cloze on basic when nobody asked for it', async () => {
    const { useCase } = buildUseCase(
      '```json\n[{"front": "Water is {{c1::H2O}}.", "back": ""}]\n```'
    );

    const result = await useCase.execute({
      user: FREE_USER,
      content: 'make cards about water',
      conversationHistory: [],
      templateSlug: 'basic',
    });

    expect(result.cards?.[0].front).not.toContain('{{c1::');
  });
});

class FakeAttachmentBlobStorage {
  store = new Map<string, Buffer>();
  failNextUpload = false;
  getCalls = 0;

  async uploadFile(name: string, data: Buffer | string): Promise<void> {
    if (this.failNextUpload) {
      this.failNextUpload = false;
      throw new Error('upload failed');
    }
    this.store.set(name, Buffer.from(data));
  }

  async getFileContents(key: string): Promise<{ Body: Buffer | undefined }> {
    this.getCalls++;
    const body = this.store.get(key);
    if (body == null) {
      throw new Error('NoSuchKey');
    }
    return { Body: body };
  }
}

function buildUseCaseWithAttachmentPersistence(responseContent: string) {
  const messagesRepo = new InMemoryChatMessagesRepository();
  const conversationsRepo = new InMemoryConversationsRepository();
  const attachmentsRepo = new InMemoryChatAttachmentsRepository();
  const storage = new FakeAttachmentBlobStorage();
  const anthropic = buildAnthropicMock(responseContent);
  const useCase = new ChatUseCase(
    messagesRepo,
    conversationsRepo,
    anthropic as never,
    attachmentsRepo,
    storage
  );
  return {
    messagesRepo,
    conversationsRepo,
    attachmentsRepo,
    storage,
    anthropic,
    useCase,
  };
}

describe('attachment blob persistence', () => {
  const PDF_ATTACHMENT = {
    mimeType: 'application/pdf',
    data: Buffer.from('%PDF-1.4 fake'),
    fileName: 'notes.pdf',
  };

  it('persists binary attachments after a successful turn', async () => {
    const { attachmentsRepo, storage, useCase } =
      buildUseCaseWithAttachmentPersistence('ok');

    const result = await useCase.execute({
      user: PATREON_USER,
      content: 'make cards',
      conversationHistory: [],
      attachments: [PDF_ATTACHMENT],
    });

    expect(attachmentsRepo.rows).toEqual([
      expect.objectContaining({
        userId: PATREON_USER.owner,
        messageId: 1,
        filename: 'notes.pdf',
        contentType: 'application/pdf',
        byteSize: PDF_ATTACHMENT.data.length,
        s3Key: `chat-attachments/${PATREON_USER.owner}/${result.conversationId}/1/0-notes.pdf`,
      }),
    ]);
    expect(
      storage.store
        .get(attachmentsRepo.rows[0].s3Key)
        ?.equals(PDF_ATTACHMENT.data)
    ).toBe(true);
  });

  it('persists nothing for text-only attachments', async () => {
    const { attachmentsRepo, storage, useCase } =
      buildUseCaseWithAttachmentPersistence('ok');

    await useCase.execute({
      user: PATREON_USER,
      content: 'make cards',
      conversationHistory: [],
      attachments: [
        {
          mimeType: 'text/markdown',
          data: Buffer.from('# Notes'),
          fileName: 'notes.md',
        },
      ],
    });

    expect(attachmentsRepo.rows).toEqual([]);
    expect(storage.store.size).toBe(0);
  });

  it('still completes the turn when the blob upload fails', async () => {
    const { attachmentsRepo, storage, useCase } =
      buildUseCaseWithAttachmentPersistence('ok');
    storage.failNextUpload = true;

    const result = await useCase.execute({
      user: PATREON_USER,
      content: 'make cards',
      conversationHistory: [],
      attachments: [PDF_ATTACHMENT],
    });

    expect(result.content).toBe('ok');
    expect(attachmentsRepo.rows).toEqual([]);
  });

  async function seedBinaryTurn(deps: {
    messagesRepo: InMemoryChatMessagesRepository;
    conversationsRepo: InMemoryConversationsRepository;
  }) {
    const conversationId = await deps.conversationsRepo.create({
      userId: PATREON_USER.owner,
      title: 'Seeded',
    });
    const turns = [
      {
        role: 'user' as const,
        content: 'Create flashcards from the attached file.',
        hadBinaryAttachments: true,
      },
      { role: 'assistant' as const, content: 'old assistant reply' },
    ];
    for (const turn of turns) {
      await deps.messagesRepo.insert({
        userId: PATREON_USER.owner,
        conversationId,
        ...turn,
      });
      deps.conversationsRepo.recordMessage({
        userId: PATREON_USER.owner,
        conversationId,
        ...turn,
      });
    }
    return { conversationId, userMessageId: 1 };
  }

  it('replays a persisted attachment on regenerate', async () => {
    const deps = buildUseCaseWithAttachmentPersistence('fresh');
    const { conversationId, userMessageId } = await seedBinaryTurn(deps);
    const key = `chat-attachments/${PATREON_USER.owner}/${conversationId}/${userMessageId}/0-notes.pdf`;
    storageSeed(deps.storage, key, PDF_ATTACHMENT.data);
    await deps.attachmentsRepo.insertMany([
      {
        userId: PATREON_USER.owner,
        messageId: userMessageId,
        s3Key: key,
        filename: 'notes.pdf',
        contentType: 'application/pdf',
        byteSize: PDF_ATTACHMENT.data.length,
      },
    ]);

    const result = await deps.useCase.regenerate({
      user: PATREON_USER,
      conversationId,
    });

    expect(result.content).toBe('fresh');
    const callArg = deps.anthropic.messages.stream.mock.calls[0][0];
    const lastMessage = callArg.messages[callArg.messages.length - 1];
    expect(Array.isArray(lastMessage.content)).toBe(true);
    expect(lastMessage.content[0]).toMatchObject({
      type: 'document',
      source: { media_type: 'application/pdf' },
    });
    expect(lastMessage.content[lastMessage.content.length - 1]).toMatchObject({
      type: 'text',
      text: 'Create flashcards from the attached file.',
    });
  });

  it('refuses and clears rows when the blob is gone', async () => {
    const deps = buildUseCaseWithAttachmentPersistence('fresh');
    const { conversationId, userMessageId } = await seedBinaryTurn(deps);
    await deps.attachmentsRepo.insertMany([
      {
        userId: PATREON_USER.owner,
        messageId: userMessageId,
        s3Key: 'chat-attachments/gone.pdf',
        filename: 'notes.pdf',
        contentType: 'application/pdf',
        byteSize: 8,
      },
    ]);

    await expect(
      deps.useCase.regenerate({ user: PATREON_USER, conversationId })
    ).rejects.toBeInstanceOf(ChatAttachmentsNotReplayableError);
    expect(deps.attachmentsRepo.rows).toEqual([]);
  });

  it('refuses a pre-feature turn that has no rows', async () => {
    const deps = buildUseCaseWithAttachmentPersistence('fresh');
    const { conversationId } = await seedBinaryTurn(deps);

    await expect(
      deps.useCase.regenerate({ user: PATREON_USER, conversationId })
    ).rejects.toBeInstanceOf(ChatAttachmentsNotReplayableError);
  });

  it('never fetches blobs for a follow-up message in a conversation with expired attachments', async () => {
    const deps = buildUseCaseWithAttachmentPersistence('follow-up answer');
    const { conversationId } = await seedBinaryTurn(deps);

    const result = await deps.useCase.execute({
      user: PATREON_USER,
      content: 'tell me more',
      conversationHistory: [],
      conversationId,
    });

    expect(result.content).toBe('follow-up answer');
    expect(deps.storage.getCalls).toBe(0);
  });
});

function storageSeed(
  storage: FakeAttachmentBlobStorage,
  key: string,
  data: Buffer
): void {
  storage.store.set(key, data);
}

const FOUR_OPTIONS = '["Oslo","Bergen","Trondheim","Stavanger"]';

const WRONG_MCQ_SHAPES: [string, string][] = [
  ['options as a string', `"options":"Oslo, Bergen","correct_index":0`],
  [
    'options as an object',
    `"options":{"0":"Oslo","1":"Bergen","2":"Trondheim","3":"Stavanger"},"correct_index":0`,
  ],
  ['options null', `"options":null,"correct_index":0`],
  ['options empty', `"options":[],"correct_index":0`],
  [
    'five options',
    `"options":["Oslo","Bergen","Trondheim","Stavanger","Bodo"],"correct_index":0`,
  ],
  [
    'a number among the options',
    `"options":["Oslo",2,"Trondheim","Stavanger"],"correct_index":0`,
  ],
  [
    'null among the options',
    `"options":["Oslo",null,"Trondheim","Stavanger"],"correct_index":0`,
  ],
  [
    'an object among the options',
    `"options":["Oslo",{"text":"Bergen"},"Trondheim","Stavanger"],"correct_index":0`,
  ],
  [
    'a blank option',
    `"options":["Oslo","  ","Trondheim","Stavanger"],"correct_index":0`,
  ],
  [
    'a nested list as an option',
    `"options":[["Oslo"],"Bergen","Trondheim","Stavanger"],"correct_index":0`,
  ],
  [
    'correct_index past the last option',
    `"options":${FOUR_OPTIONS},"correct_index":4`,
  ],
  ['a negative correct_index', `"options":${FOUR_OPTIONS},"correct_index":-1`],
  [
    'a fractional correct_index',
    `"options":${FOUR_OPTIONS},"correct_index":1.5`,
  ],
  [
    'correct_index overflowing to Infinity',
    `"options":${FOUR_OPTIONS},"correct_index":1e400`,
  ],
  [
    'correct_index as a digit string',
    `"options":${FOUR_OPTIONS},"correct_index":"1"`,
  ],
  [
    'correct_index as a letter key',
    `"options":${FOUR_OPTIONS},"correct_index":"B"`,
  ],
  [
    'correct_index as a boolean',
    `"options":${FOUR_OPTIONS},"correct_index":true`,
  ],
  ['correct_index null', `"options":${FOUR_OPTIONS},"correct_index":null`],
  [
    'legacy index as a string',
    `"options":${FOUR_OPTIONS},"correctIndex":"0","back":""`,
  ],
  [
    'legacy index out of bounds',
    `"options":${FOUR_OPTIONS},"correctIndex":4,"back":""`,
  ],
  [
    'invalid canonical index alongside a legacy value',
    `"options":${FOUR_OPTIONS},"correct_index":null,"correctIndex":0,"back":""`,
  ],
  ['no correct_index', `"options":${FOUR_OPTIONS}`],
  ['correct_index with no options', `"correct_index":0`],
  [
    'an answer key not among the options',
    `"options":${FOUR_OPTIONS},"answer":"E"`,
  ],
  [
    'an answer text not among the options',
    `"options":${FOUR_OPTIONS},"correct_answer":"Copenhagen"`,
  ],
  [
    'correct_index only under an own __proto__ key',
    `"options":${FOUR_OPTIONS},"__proto__":{"correct_index":0}`,
  ],
  [
    'options only under an own __proto__ key',
    `"options":{"__proto__":${FOUR_OPTIONS}},"correct_index":0`,
  ],
];

const VALID_MCQ_JSON = `{"front":"Capital of Norway?","options":${FOUR_OPTIONS},"correct_index":0}`;

function wrongMcqJson(fields: string): string {
  return `{"front":"Capital of Norway?",${fields}}`;
}

function expectPrototypeUntouched(): void {
  const probe: Record<string, unknown> = {};
  expect(probe.correct_index).toBeUndefined();
  expect(probe.options).toBeUndefined();
}

describe('multiple-choice cards with a wrong shape', () => {
  it.each(WRONG_MCQ_SHAPES)(
    'drops a JSON-block MCQ with %s and keeps the valid cards beside it',
    async (_label, fields) => {
      const { useCase } = buildUseCase(`Deck: Capitals
\`\`\`json
[{"front":"valid q","back":"valid a"},${wrongMcqJson(fields)},${VALID_MCQ_JSON}]
\`\`\``);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'quiz me',
        conversationHistory: [],
      });

      expect(result.cards).toEqual([
        { front: 'valid q', back: 'valid a' },
        {
          front: 'Capital of Norway?',
          back: '',
          options: ['Oslo', 'Bergen', 'Trondheim', 'Stavanger'],
          correctIndex: 0,
        },
      ]);
      expect(result.deckName).toBe('Capitals');
      expectPrototypeUntouched();
    }
  );

  it.each(WRONG_MCQ_SHAPES)(
    'answers a JSON block whose only card is an MCQ with %s as prose with no cards',
    async (_label, fields) => {
      const reply = `Here you go:
\`\`\`json
[${wrongMcqJson(fields)}]
\`\`\``;
      const { useCase } = buildUseCase(reply);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'quiz me',
        conversationHistory: [],
      });

      expect(result.cards).toBeUndefined();
      expect(result.content).toBe(reply);
    }
  );

  it.each(WRONG_MCQ_SHAPES)(
    'drops a stored MCQ with %s when the conversation is reopened',
    async (_label, fields) => {
      const conversationsRepo = new InMemoryConversationsRepository();
      const conversationId = await conversationsRepo.create({
        userId: FREE_USER.owner,
        title: 'Capitals',
      });
      conversationsRepo.recordMessage({
        userId: FREE_USER.owner,
        conversationId,
        role: 'assistant',
        content: `\`\`\`json\n[${wrongMcqJson(fields)},${VALID_MCQ_JSON}]\n\`\`\``,
      });

      const view = await new ConversationsUseCase(conversationsRepo).get({
        userId: FREE_USER.owner,
        conversationId,
      });

      const assistant = view?.messages.find((m) => m.role === 'assistant');
      expect(assistant?.cards).toEqual([
        {
          front: 'Capital of Norway?',
          back: '',
          options: ['Oslo', 'Bergen', 'Trondheim', 'Stavanger'],
          correctIndex: 0,
        },
      ]);
    }
  );

  it.each(WRONG_MCQ_SHAPES)(
    'drops a tool-call MCQ with %s and keeps the valid card beside it',
    async (_label, fields) => {
      const { useCase } = buildUseCaseWithBlocks([
        {
          type: 'tool_use',
          name: 'emit_mcq_cards',
          input: JSON.parse(
            `{"cards":[${wrongMcqJson(fields)},${VALID_MCQ_JSON}]}`
          ),
        },
      ]);

      const result = await useCase.execute({
        user: FREE_USER,
        content: 'quiz me',
        conversationHistory: [],
        templateSlug: 'mcq',
      });

      expect(result.cards).toEqual([
        {
          front: 'Capital of Norway?',
          back: '',
          options: ['Oslo', 'Bergen', 'Trondheim', 'Stavanger'],
          correctIndex: 0,
        },
      ]);
      expectPrototypeUntouched();
    }
  );

  it.each(WRONG_MCQ_SHAPES)(
    'refuses a tool call whose only MCQ has %s with McqExtractionFailedError',
    async (_label, fields) => {
      const { useCase } = buildUseCaseWithBlocks([
        {
          type: 'tool_use',
          name: 'emit_mcq_cards',
          input: JSON.parse(`{"cards":[${wrongMcqJson(fields)}]}`),
        },
      ]);

      await expect(
        useCase.execute({
          user: FREE_USER,
          content: 'quiz me',
          conversationHistory: [],
          templateSlug: 'mcq',
        })
      ).rejects.toBeInstanceOf(McqExtractionFailedError);
    }
  );
});

describe('attachment text past the 90-day retention', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const SENT_AT = new Date('2027-01-10T12:00:00Z');
  const STORED_TEXT =
    '<file name="notes.md">Mitochondria are the powerhouse.</file>';
  const TYPED_TEXT = 'Make cards from my notes';

  type SeedTurn = {
    role: 'user' | 'assistant';
    content: string;
    attachmentText?: string | null;
    hadBinaryAttachments?: boolean;
  };

  function daysAfterSending(days: number): Date {
    return new Date(SENT_AT.getTime() + days * DAY_MS);
  }

  async function seedConversation(
    deps: {
      messagesRepo: InMemoryChatMessagesRepository;
      conversationsRepo: InMemoryConversationsRepository;
    },
    turns: SeedTurn[]
  ): Promise<number> {
    const conversationId = await deps.conversationsRepo.create({
      userId: PATREON_USER.owner,
      title: 'Seeded',
    });
    await seedConversationTurns(deps, conversationId, turns);
    return conversationId;
  }

  function sentText(stream: Mock): string {
    const callArg = stream.mock.calls[0][0];
    return callArg.messages
      .map((m: { content: unknown }) =>
        typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
      )
      .join('\n');
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(SENT_AT);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    [89, true],
    [91, false],
  ])(
    'a follow-up %i days after the upload replays the stored text: %s',
    async (days, replayed) => {
      const deps = buildUseCase('answer');
      const conversationId = await seedConversation(deps, [
        { role: 'user', content: TYPED_TEXT, attachmentText: STORED_TEXT },
        { role: 'assistant', content: 'old assistant reply' },
      ]);
      vi.setSystemTime(daysAfterSending(days));

      await deps.useCase.execute({
        user: PATREON_USER,
        content: 'One more card please',
        conversationHistory: [],
        conversationId,
      });

      const text = sentText(deps.anthropic.messages.stream);
      expect(text.includes('Mitochondria are the powerhouse.')).toBe(replayed);
      expect(text).toContain(TYPED_TEXT);
      expect(text).toContain('One more card please');
    }
  );

  it.each([
    [89, true],
    [91, false],
  ])(
    'regenerating the turn %i days after the upload replays the stored text: %s',
    async (days, replayed) => {
      const deps = buildUseCase('fresh');
      const conversationId = await seedConversation(deps, [
        { role: 'user', content: TYPED_TEXT, attachmentText: STORED_TEXT },
        { role: 'assistant', content: 'old assistant reply' },
      ]);
      vi.setSystemTime(daysAfterSending(days));

      await deps.useCase.regenerate({ user: PATREON_USER, conversationId });

      const callArg = deps.anthropic.messages.stream.mock.calls[0][0];
      const lastMessage = callArg.messages[callArg.messages.length - 1];
      expect(lastMessage.role).toBe('user');
      expect(
        lastMessage.content.includes('Mitochondria are the powerhouse.')
      ).toBe(replayed);
      expect(lastMessage.content).toContain(TYPED_TEXT);
    }
  );

  it.each([
    [89, true],
    [91, false],
  ])(
    'regenerating a later turn %i days after an earlier upload replays its text in history: %s',
    async (days, replayed) => {
      const deps = buildUseCase('fresh');
      const conversationId = await seedConversation(deps, [
        { role: 'user', content: TYPED_TEXT, attachmentText: STORED_TEXT },
        { role: 'assistant', content: 'first reply' },
      ]);
      vi.setSystemTime(daysAfterSending(days));
      await seedConversationTurns(deps, conversationId, [
        { role: 'user', content: 'And the cell wall?' },
        { role: 'assistant', content: 'second reply' },
      ]);

      await deps.useCase.regenerate({ user: PATREON_USER, conversationId });

      const text = sentText(deps.anthropic.messages.stream);
      expect(text.includes('Mitochondria are the powerhouse.')).toBe(replayed);
      expect(text).toContain(TYPED_TEXT);
      expect(text).toContain('And the cell wall?');
    }
  );

  it.each([
    [89, true],
    [91, false],
  ])(
    'regenerating a file turn %i days after the upload sends the stored file: %s',
    async (days, replayed) => {
      const deps = buildUseCaseWithAttachmentPersistence('fresh');
      const conversationId = await seedConversation(deps, [
        {
          role: 'user',
          content: 'Create flashcards from the attached file.',
          hadBinaryAttachments: true,
        },
        { role: 'assistant', content: 'old assistant reply' },
      ]);
      const key = `chat-attachments/${PATREON_USER.owner}/${conversationId}/1/0-notes.pdf`;
      storageSeed(deps.storage, key, Buffer.from('%PDF-1.4 fake'));
      await deps.attachmentsRepo.insertMany([
        {
          userId: PATREON_USER.owner,
          messageId: 1,
          s3Key: key,
          filename: 'notes.pdf',
          contentType: 'application/pdf',
          byteSize: 13,
        },
      ]);
      vi.setSystemTime(daysAfterSending(days));

      const regenerating = deps.useCase.regenerate({
        user: PATREON_USER,
        conversationId,
      });

      if (replayed) {
        await expect(regenerating).resolves.toMatchObject({ content: 'fresh' });
      } else {
        await expect(regenerating).rejects.toBeInstanceOf(
          ChatAttachmentsNotReplayableError
        );
      }
      expect(deps.storage.getCalls).toBe(replayed ? 1 : 0);
    }
  );

  async function seedConversationTurns(
    deps: {
      messagesRepo: InMemoryChatMessagesRepository;
      conversationsRepo: InMemoryConversationsRepository;
    },
    conversationId: number,
    turns: SeedTurn[]
  ): Promise<void> {
    for (const turn of turns) {
      await deps.messagesRepo.insert({
        userId: PATREON_USER.owner,
        conversationId,
        ...turn,
      });
      deps.conversationsRepo.recordMessage({
        userId: PATREON_USER.owner,
        conversationId,
        ...turn,
      });
    }
  }
});
