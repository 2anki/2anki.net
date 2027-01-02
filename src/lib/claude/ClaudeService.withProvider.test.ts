import { generateDeckInfoWithProvider } from './ClaudeService';
import type {
  CardModelProvider,
  ChunkCardsRequest,
} from './providers/CardModelProvider';

function providerReplying(text: string) {
  const requests: ChunkCardsRequest[] = [];
  const refuse = () => Promise.reject(new Error('not used'));
  const provider: CardModelProvider = {
    id: 'openai',
    cardModel: 'gpt-6.2-sol',
    isTransientError: () => false,
    writeChunkCards: async (request) => {
      requests.push(request);
      return {
        text,
        stop: 'end',
        providerStopReason: 'stop',
        model: 'gpt-6.2-sol',
        usage: null,
      };
    },
    readPdfPage: refuse,
    convertFile: refuse,
    chatTurn: refuse,
    suggestTags: refuse,
    designNoteType: refuse,
    readPhoto: refuse,
  };
  return { provider, requests };
}

describe('generateDeckInfoWithProvider', () => {
  it('writes the cards with the provider it is given', async () => {
    const { provider, requests } = providerReplying(
      JSON.stringify([
        {
          deck: 'Biology',
          cards: [{ q: 'What does a leaf make?', a: 'Sugar' }],
        },
      ])
    );

    const decks = await generateDeckInfoWithProvider(
      provider,
      '<article><h1>Leaves</h1><p>A leaf makes sugar from light.</p></article>',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {}
    );

    expect(requests).toHaveLength(1);
    expect(requests[0].documentPart).toContain('A leaf makes sugar');
    expect(decks.flatMap((deck) => deck.cards)).toMatchObject([
      { name: 'What does a leaf make?', back: 'Sugar' },
    ]);
  });
});
