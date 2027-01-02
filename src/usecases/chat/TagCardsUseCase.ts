import type Anthropic from '@anthropic-ai/sdk';
import { recordClaudeUsage } from '../../lib/claude/recordClaudeUsage';
import {
  aiProviderSubjectOf,
  resolveCardModelProvider,
} from '../../lib/claude/providers/resolveCardModelProvider';
import { withAiBudget } from '../../lib/claude/aiSpendGuard';
import type { CardModelProviderId } from '../../lib/claude/providers/CardModelProvider';
import { assertChatConsentCovers } from '../../lib/claude/providers/chatConsent';
import type { IChatMessagesRepository } from '../../data_layer/ChatMessagesRepository';
import {
  rewriteAssistantContentWithTaggedCards,
  extractCards,
  type ChatCard,
} from './ChatUseCase';

const MAX_TOKENS = 1024;
const MAX_TAGS_PER_CARD = 3;

const TAGGING_SYSTEM_PROMPT = `You suggest short subject tags for Anki flashcards.

For each card you receive, output 1 to ${MAX_TAGS_PER_CARD} concise tags describing the card's subject area or topic. Tags must be lowercase, hyphenated (no spaces), and shorter than 24 characters each. Avoid generic tags like "card", "flashcard", "study", "anki", "fact".

Return ONLY a JSON array of arrays — one inner array of strings per input card, in the same order. No prose, no markdown, no code fences.

Example input: 2 cards.
Example output:
[["geography","norway"],["math","fractions"]]`;

export interface TagCardsInput {
  cards: { front: string; back: string }[];
  userId?: number;
  conversationId?: number | null;
  consentedProvider?: CardModelProviderId | null;
}

export interface TagCardsResult {
  tags: string[][];
  saved?: boolean;
  reason?: 'no_matching_deck';
}

const TAG_PATTERN = /^[a-z0-9][a-z0-9-]{0,23}$/;

function normalizeTag(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '');
  if (!TAG_PATTERN.test(cleaned)) return null;
  return cleaned;
}

function normalizeTagList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_TAGS_PER_CARD) break;
    const tag = normalizeTag(item);
    if (tag != null && !seen.has(tag)) {
      seen.add(tag);
      out.push(tag);
    }
  }
  return out;
}

export function parseTagsResponse(
  text: string,
  expectedLength: number
): string[][] {
  const trimmed = text.trim();
  const stripped = trimmed.startsWith('```')
    ? trimmed
        .replace(/^```[a-zA-Z]*\s*/, '')
        .replace(/```$/, '')
        .trim()
    : trimmed;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    return Array.from({ length: expectedLength }, () => []);
  }
  if (!Array.isArray(parsed)) {
    return Array.from({ length: expectedLength }, () => []);
  }
  const out: string[][] = [];
  for (let i = 0; i < expectedLength; i++) {
    out.push(normalizeTagList(parsed[i]));
  }
  return out;
}

export class TagCardsUseCase {
  constructor(
    private readonly anthropic: Anthropic,
    private readonly messagesRepo?: IChatMessagesRepository
  ) {}

  async execute(input: TagCardsInput): Promise<TagCardsResult> {
    if (input.cards.length === 0) {
      return { tags: [] };
    }

    const { messagesRepo } = this;
    const { userId, conversationId } = input;
    if (messagesRepo == null || userId == null || conversationId == null) {
      return { tags: await this.generateTags(input) };
    }

    const reply = await findTaggedReply(messagesRepo, {
      userId,
      conversationId,
      cards: input.cards,
    });
    if (reply == null) {
      console.info('[chat-tag] no matching deck in the conversation', {
        cardCount: input.cards.length,
      });
      return {
        tags: input.cards.map(() => []),
        saved: false,
        reason: 'no_matching_deck',
      };
    }

    const tags = await this.generateTags(input);
    const saved = await writeTags(messagesRepo, { userId, reply, tags });
    return { tags, saved };
  }

  private async generateTags(input: TagCardsInput): Promise<string[][]> {
    const userPayload = input.cards.map((c, i) => ({
      i,
      front: c.front,
      back: c.back,
    }));

    const provider = await resolveCardModelProvider(
      aiProviderSubjectOf(input.userId ?? null),
      this.anthropic
    );
    if (provider.id !== 'anthropic') {
      assertChatConsentCovers(provider.id, input.consentedProvider);
    }
    const reply = await withAiBudget(input.userId ?? null, async () => {
      const suggested = await provider.suggestTags({
        systemPrompt: TAGGING_SYSTEM_PROMPT,
        prompt: `Tag these ${userPayload.length} cards:\n\n${JSON.stringify(userPayload)}`,
        maxTokens: MAX_TOKENS,
      });

      recordClaudeUsage({
        surface: 'chat_tagging',
        model: suggested.model,
        usage: suggested.usage,
        userId: input.userId ?? null,
        provider: provider.id,
      });

      return suggested;
    });

    return parseTagsResponse(reply.text, input.cards.length);
  }
}

interface TaggedReply {
  id: number;
  content: string;
  storedCards: ChatCard[];
}

async function findTaggedReply(
  messagesRepo: IChatMessagesRepository,
  input: {
    userId: number;
    conversationId: number;
    cards: { front: string; back: string }[];
  }
): Promise<TaggedReply | null> {
  const replies = await messagesRepo.listAssistantInConversation({
    userId: input.userId,
    conversationId: input.conversationId,
  });
  for (const reply of replies) {
    const storedCards = cardsMatching(reply.content, input.cards);
    if (storedCards != null) {
      return { id: reply.id, content: reply.content, storedCards };
    }
  }
  return null;
}

async function writeTags(
  messagesRepo: IChatMessagesRepository,
  input: { userId: number; reply: TaggedReply; tags: string[][] }
): Promise<boolean> {
  if (input.tags.every((list) => list.length === 0)) return false;
  const tagged = input.reply.storedCards.map((card, i) => {
    const generated = input.tags[i] ?? [];
    return generated.length > 0 ? { ...card, tags: generated } : card;
  });
  return messagesRepo.updateContent({
    userId: input.userId,
    messageId: input.reply.id,
    content: rewriteAssistantContentWithTaggedCards(
      input.reply.content,
      tagged
    ),
  });
}

function sameCards(
  stored: ChatCard[],
  requested: { front: string; back: string }[]
): boolean {
  return (
    stored.length === requested.length &&
    stored.every(
      (card, i) =>
        card.front === requested[i].front && card.back === requested[i].back
    )
  );
}

function cardsMatching(
  content: string,
  requested: { front: string; back: string }[]
): ChatCard[] | null {
  const { cards: storedCards } = extractCards(content, true);
  if (storedCards == null) return null;
  if (sameCards(storedCards, requested)) return storedCards;
  const shownWithoutCloze = extractCards(content, true, true).cards ?? [];
  return sameCards(shownWithoutCloze, requested) ? storedCards : null;
}
