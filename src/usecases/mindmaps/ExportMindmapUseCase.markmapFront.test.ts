import { vi } from 'vitest';
process.env.SKIP_CREATE_DECK = '1';

import { ExportMindmapUseCase } from './ExportMindmapUseCase';
import { MindmapData } from './MindmapData';
import { MindmapRepositoryInterface } from '../../data_layer/MindmapRepository';
import StorageHandler from '../../lib/storage/StorageHandler';
import { MindmapsId } from '../../data_layer/public/Mindmaps';
import { UsersId } from '../../data_layer/public/Users';

const data: MindmapData = {
  nodes: [{ id: 'a', label: 'Heart' }],
  edges: [],
};

async function exportMarkmap(deckName: string | undefined, title: string) {
  const repo = {
    findById: vi.fn().mockResolvedValue({ id: 1, title, data }),
  };
  const storage = { getFileContents: vi.fn() };
  const useCase = new ExportMindmapUseCase(
    repo as unknown as MindmapRepositoryInterface,
    storage as unknown as StorageHandler
  );
  const result = await useCase.execute({
    id: 'map-1' as MindmapsId,
    userId: 2 as UsersId,
    deckName,
    cardType: 'markmap',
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

  it('keeps a plain deck name unchanged on the card front', async () => {
    const payload = await exportMarkmap('Anatomy', 'Anatomy');
    expect(payload[0].cards[0].name).toBe('Anatomy');
  });
});
