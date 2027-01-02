import type {
  CardModelProvider,
  CardModelProviderId,
  CardModelReply,
  ChunkCardsRequest,
} from '../../src/lib/claude/providers/CardModelProvider';

const CARDS_BY_PROVIDER = new Map<CardModelProviderId, number>([
  ['anthropic', 6],
  ['openai', 5],
  ['gemini', 4],
  ['mistral', 3],
]);

function sentencesOf(documentPart: string): string[] {
  return documentPart
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.?!])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 20);
}

function stubCards(id: CardModelProviderId, documentPart: string) {
  const count = CARDS_BY_PROVIDER.get(id) ?? 3;
  const cards: Array<{ q: string; a: string; cloze?: boolean }> = sentencesOf(
    documentPart
  )
    .slice(0, count)
    .map((sentence) => ({
      q: `What do the notes say starting "${sentence.split(' ').slice(0, 4).join(' ')}"?`,
      a: sentence,
    }));
  if (id === 'gemini' && cards.length > 0) {
    cards.push({ q: `${cards[0].q} `, a: `${cards[0].a} (again)` });
  }
  if (id === 'mistral') {
    cards.push({ q: 'The {{c1::unclosed cloze', a: '', cloze: true });
  }
  return cards;
}

export function createStubCardModelProvider(
  id: CardModelProviderId
): CardModelProvider {
  const refuse = () =>
    Promise.reject(new Error('The stub provider only writes chunk cards'));
  return {
    id,
    cardModel: `stub-${id}`,
    isTransientError: () => false,
    async writeChunkCards(request: ChunkCardsRequest): Promise<CardModelReply> {
      request.onText();
      const text = JSON.stringify([
        { deck: 'Stub deck', cards: stubCards(id, request.documentPart) },
      ]);
      const inputChars =
        request.systemPrompt.length +
        request.documentPart.length +
        request.jobPart.length;
      return {
        text,
        stop: 'end',
        providerStopReason: 'end_turn',
        model: `stub-${id}`,
        usage: {
          input_tokens: Math.ceil(inputChars / 4),
          output_tokens: Math.ceil(text.length / 4),
        },
      };
    },
    readPdfPage: refuse,
    convertFile: refuse,
    chatTurn: refuse,
    suggestTags: refuse,
    designNoteType: refuse,
    readPhoto: refuse,
  };
}
