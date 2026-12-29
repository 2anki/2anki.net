import type Anthropic from '@anthropic-ai/sdk';
import { recordClaudeUsage } from '../../lib/claude/recordClaudeUsage';
import { withAiBudget } from '../../lib/claude/aiSpendGuard';
import type { IChatMessagesRepository } from '../../data_layer/ChatMessagesRepository';
import {
  rewriteAssistantContentWithTaggedCards,
  extractCards,
  type ChatCard,
} from './ChatUseCase';

const TAGGING_MODEL = 'claude-haiku-4-5-20251001';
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
}

export interface TagCardsResult {
  tags: string[][];
  saved?: boolean;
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

    const userPayload = input.cards.map((c, i) => ({
      i,
      front: c.front,
      back: c.back,
    }));

    const message = await withAiBudget(input.userId ?? null, async () => {
      const created = await this.anthropic.messages.create({
        model: TAGGING_MODEL,
        max_tokens: MAX_TOKENS,
        system: [
          {
            type: 'text',
            text: TAGGING_SYSTEM_PROMPT,
            cache_control: { type: 'ephemeral' },
          },
        ],
        messages: [
          {
            role: 'user',
            content: `Tag these ${userPayload.length} cards:\n\n${JSON.stringify(userPayload)}`,
          },
        ],
      });

      recordClaudeUsage({
        surface: 'chat_tagging',
        model: created.model,
        usage: created.usage,
        userId: input.userId ?? null,
      });

      return created;
    });

    const text = message.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');

    const tags = parseTagsResponse(text, input.cards.length);

    if (
      this.messagesRepo != null &&
      input.userId != null &&
      input.conversationId != null
    ) {
      const saved = await this.persistTags({
        userId: input.userId,
        conversationId: input.conversationId,
        cards: input.cards,
        tags,
      });
      return { tags, saved };
    }

    return { tags };
  }

  private async persistTags(input: {
    userId: number;
    conversationId: number;
    cards: { front: string; back: string }[];
    tags: string[][];
  }): Promise<boolean> {
    if (this.messagesRepo == null) return false;
    if (input.tags.every((list) => list.length === 0)) return false;
    const replies = await this.messagesRepo.listAssistantInConversation({
      userId: input.userId,
      conversationId: input.conversationId,
    });
    for (const reply of replies) {
      const storedCards = cardsMatching(reply.content, input.cards);
      if (storedCards == null) continue;
      const tagged = storedCards.map((card, i) => {
        const generated = input.tags[i] ?? [];
        return generated.length > 0 ? { ...card, tags: generated } : card;
      });
      return this.messagesRepo.updateContent({
        userId: input.userId,
        messageId: reply.id,
        content: rewriteAssistantContentWithTaggedCards(reply.content, tagged),
      });
    }
    return false;
  }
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
