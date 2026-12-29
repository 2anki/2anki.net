import { vi } from 'vitest';
process.env.SKIP_CREATE_DECK = '1';

import { ExportMindmapUseCase, MindmapCardType } from './ExportMindmapUseCase';
import { MindmapData } from './MindmapData';
import { MindmapRepositoryInterface } from '../../data_layer/MindmapRepository';
import StorageHandler from '../../lib/storage/StorageHandler';
import { MindmapsId } from '../../data_layer/public/Mindmaps';
import { UsersId } from '../../data_layer/public/Users';

const data: MindmapData = {
  nodes: [
    { id: 'a', label: 'Heart' },
    { id: 'b', label: 'Aorta' },
  ],
  edges: [{ source: 'a', target: 'b' }],
};

async function exportMarkmap(
  deckName: string | undefined,
  title: string,
  cardType: MindmapCardType = 'markmap',
  mapData: MindmapData = data
) {
  const repo = {
    findById: vi.fn().mockResolvedValue({ id: 1, title, data: mapData }),
  };
  const storage = {
    getFileContents: vi.fn().mockResolvedValue({ Body: Buffer.from('png') }),
    uniqify: vi.fn().mockReturnValue('2-saved.apkg'),
    uploadFile: vi.fn().mockResolvedValue(undefined),
  };
  const useCase = new ExportMindmapUseCase(
    repo as unknown as MindmapRepositoryInterface,
    storage as unknown as StorageHandler,
    { update: vi.fn().mockResolvedValue([]) }
  );
  const result = await useCase.execute({
    id: 'map-1' as MindmapsId,
    userId: 2 as UsersId,
    deckName,
    cardType,
    isPaying: false,
  });
  return JSON.parse(result.buffer.toString());
}

describe('ExportMindmapUseCase markmap card front', () => {
  it('escapes markup in a requested deck name on the card front', async () => {
    const payload = await exportMarkmap('<b onclick="x">Deck</b>', 'Anatomy');
    const deck = payload[0];
    expect(deck.name).toBe('<b onclick="x">Deck</b>');
    expect(deck.cards[0].name).toBe(
      '&lt;b onclick=&quot;x&quot;&gt;Deck&lt;/b&gt;'
    );
  });

  it('escapes markup in the stored map title on the card front', async () => {
    const payload = await exportMarkmap(undefined, "Tom's <i>map</i>");
    expect(payload[0].cards[0].name).toBe('Tom&#39;s &lt;i&gt;map&lt;/i&gt;');
  });

  it('flags the escaped front so the card id matches decks exported before', async () => {
    const payload = await exportMarkmap(undefined, "Tom's <i>map</i>");
    expect(payload[0].cards[0].frontEscaped).toBe(true);
  });

  it('keeps a plain deck name unchanged on the card front', async () => {
    const payload = await exportMarkmap('Anatomy', 'Anatomy');
    expect(payload[0].cards[0].name).toBe('Anatomy');
  });

  it.each<MindmapCardType>(['basic', 'cloze'])(
    'leaves %s cards unflagged, since their fronts are not escaped here',
    async (cardType) => {
      const payload = await exportMarkmap(undefined, "Tom's map", cardType);
      expect(payload[0].cards[0]).not.toHaveProperty('frontEscaped');
    }
  );

  it.each<MindmapCardType>(['basic', 'cloze'])(
    'keys an exported %s card with an image node on its pre-escaping front',
    async (cardType) => {
      const imageData: MindmapData = {
        nodes: [
          {
            id: 'a',
            label: "Tom's & co",
            image: {
              url: 'mindmaps/2/1/heart.png',
              width: 10,
              height: 10,
            },
          },
          { id: 'b', label: 'Aorta' },
        ],
        edges: [{ source: 'a', target: 'b' }],
      };
      const payload = await exportMarkmap(
        'Anatomy',
        'Anatomy',
        cardType,
        imageData
      );
      const card = payload[0].cards[0];
      expect(card.name).toContain('alt="Tom&#39;s &amp; co"');
      expect(card.guidFront).toContain(`alt="Tom's & co"`);
    }
  );
});
