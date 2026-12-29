import { vi } from 'vitest';
process.env.SKIP_CREATE_DECK = '1';

import { ExportMindmapUseCase, MindmapCardType } from './ExportMindmapUseCase';
import { MindmapData } from './MindmapData';
import { MindmapRepositoryInterface } from '../../data_layer/MindmapRepository';
import StorageHandler from '../../lib/storage/StorageHandler';
import { MindmapsId } from '../../data_layer/public/Mindmaps';
import { UsersId } from '../../data_layer/public/Users';
import { MAX_MARKDOWN_LABEL_CHARS } from './mindmapLabelHtml';
import { markdownNestedTooDeeply } from '../../test/fakes/nestedHtml';
import { MAX_MINDMAP_EXPORT_CHARS } from './mindmapExportLimits';

const mapWithIsolatedImageNode: MindmapData = {
  nodes: [
    {
      id: 'a',
      label: 'Heart',
      image: { url: 'mindmaps/2/1/heart.png', width: 10, height: 10 },
    },
    {
      id: 'b',
      label: 'Aorta',
      image: { url: 'mindmaps/2/1/aorta.png', width: 10, height: 10 },
    },
    {
      id: 'floating',
      label: 'Floating note',
      image: { url: 'mindmaps/2/1/floating.png', width: 10, height: 10 },
    },
  ],
  edges: [{ source: 'a', target: 'b' }],
};

const mapWithRootlessCycle: MindmapData = {
  nodes: [
    {
      id: 'anchor',
      label: 'Anchor',
      image: { url: 'mindmaps/2/1/anchor.png', width: 10, height: 10 },
    },
    {
      id: 'x',
      label: 'Cycle X',
      image: { url: 'mindmaps/2/1/cyclex.png', width: 10, height: 10 },
    },
    {
      id: 'y',
      label: 'Cycle Y',
      image: { url: 'mindmaps/2/1/cycley.png', width: 10, height: 10 },
    },
  ],
  edges: [
    { source: 'x', target: 'y' },
    { source: 'y', target: 'x' },
  ],
};

function buildUseCase(data: MindmapData) {
  const repo = {
    findById: vi.fn().mockResolvedValue({ id: 1, title: 'Anatomy', data }),
  };
  const storage = {
    getFileContents: vi
      .fn()
      .mockResolvedValue({ Body: Buffer.from('png-bytes') }),
    uniqify: vi.fn().mockReturnValue('2-saved.apkg'),
    uploadFile: vi.fn().mockResolvedValue(undefined),
  };
  const myDecks = { update: vi.fn().mockResolvedValue([]) };
  const useCase = new ExportMindmapUseCase(
    repo as unknown as MindmapRepositoryInterface,
    storage as unknown as StorageHandler,
    myDecks
  );
  return { useCase, storage, myDecks };
}

function runExport(data: MindmapData, cardType: MindmapCardType) {
  const { useCase, storage, myDecks } = buildUseCase(data);
  return useCase
    .execute({
      id: 'map-1' as MindmapsId,
      userId: 2 as UsersId,
      cardType,
      isPaying: false,
    })
    .then((result) => ({ result, storage, myDecks }));
}

describe('ExportMindmapUseCase saving to My decks', () => {
  it.each<MindmapCardType>(['basic', 'cloze', 'markmap'])(
    'marks the saved %s deck as made from a mind map',
    async (cardType) => {
      const { myDecks } = await runExport(mapWithIsolatedImageNode, cardType);
      expect(myDecks.update).toHaveBeenCalledWith(
        2,
        'Anatomy.apkg',
        '2-saved.apkg',
        expect.any(Number),
        'mindmap'
      );
    }
  );
});

describe('ExportMindmapUseCase media bundling', () => {
  it('does not fetch or bundle an isolated node image on basic export', async () => {
    const { result, storage } = await runExport(
      mapWithIsolatedImageNode,
      'basic'
    );
    const fetchedKeys = storage.getFileContents.mock.calls.map((c) => c[0]);
    expect(fetchedKeys).toContain('mindmaps/2/1/heart.png');
    expect(fetchedKeys).toContain('mindmaps/2/1/aorta.png');
    expect(fetchedKeys).not.toContain('mindmaps/2/1/floating.png');
    expect(result.buffer.toString()).not.toContain('floating.png');
    expect(result.excludedNodeCount).toBe(1);
  });

  it('still fetches the isolated node image on cloze export, where it becomes a card', async () => {
    const { result, storage } = await runExport(
      mapWithIsolatedImageNode,
      'cloze'
    );
    const fetchedKeys = storage.getFileContents.mock.calls.map((c) => c[0]);
    expect(fetchedKeys).toContain('mindmaps/2/1/floating.png');
    expect(result.buffer.toString()).toContain('floating.png');
  });

  it('bundles reachable-node images on markmap export', async () => {
    const { storage } = await runExport(mapWithIsolatedImageNode, 'markmap');
    const fetchedKeys = storage.getFileContents.mock.calls.map((c) => c[0]);
    expect(fetchedKeys).toContain('mindmaps/2/1/heart.png');
    expect(fetchedKeys).toContain('mindmaps/2/1/aorta.png');
    expect(fetchedKeys).toContain('mindmaps/2/1/floating.png');
  });

  it('does not bundle rootless-cycle node media on markmap export', async () => {
    const { result, storage } = await runExport(
      mapWithRootlessCycle,
      'markmap'
    );
    const fetchedKeys = storage.getFileContents.mock.calls.map((c) => c[0]);
    expect(fetchedKeys).toContain('mindmaps/2/1/anchor.png');
    expect(fetchedKeys).not.toContain('mindmaps/2/1/cyclex.png');
    expect(fetchedKeys).not.toContain('mindmaps/2/1/cycley.png');
    expect(result.buffer.toString()).not.toContain('cyclex.png');
    expect(result.buffer.toString()).not.toContain('cycley.png');
    expect(result.excludedNodeCount).toBe(2);
  });

  it('keeps connected-node media intact on basic export', async () => {
    const { result } = await runExport(mapWithIsolatedImageNode, 'basic');
    const payload = result.buffer.toString();
    expect(payload).toContain('heart.png');
    expect(payload).toContain('aorta.png');
  });

  it('does not fetch or bundle an image key from another user', async () => {
    const data: MindmapData = {
      nodes: [
        {
          id: 'a',
          label: 'Mine',
          image: { url: 'mindmaps/2/1/mine.png', width: 10, height: 10 },
        },
        {
          id: 'b',
          label: 'Theirs',
          image: { url: 'mindmaps/99/7/theirs.png', width: 10, height: 10 },
        },
      ],
      edges: [{ source: 'a', target: 'b' }],
    };

    const { result, storage } = await runExport(data, 'basic');

    const fetchedKeys = storage.getFileContents.mock.calls.map((c) => c[0]);
    expect(fetchedKeys).toEqual(['mindmaps/2/1/mine.png']);
    expect(result.buffer.toString()).not.toContain('theirs.png');
  });
});

describe('ExportMindmapUseCase with a label nested too deeply', () => {
  it.each(['basic', 'cloze'] as const)(
    'exports the %s deck with the label shown as text',
    async (cardType) => {
      const label = markdownNestedTooDeeply();
      expect(label.length).toBeGreaterThan(MAX_MARKDOWN_LABEL_CHARS);

      const { result } = await runExport(
        {
          nodes: [
            { id: 'a', label: 'Heart' },
            { id: 'b', label },
          ],
          edges: [{ source: 'a', target: 'b' }],
        },
        cardType
      );

      const deck = result.buffer.toString();
      expect(deck).toContain(label);
      expect(deck).not.toContain('<em>');
    }
  );
});

describe('ExportMindmapUseCase with a stored map whose links multiply its paths', () => {
  function storedLattice(layers: number): MindmapData {
    const nodes = [{ id: 'root', label: 'Root' }];
    const edges: MindmapData['edges'] = [];
    let previous = ['root'];
    for (let layer = 0; layer < layers; layer++) {
      const current = [`${layer}-a`, `${layer}-b`];
      for (const id of current) nodes.push({ id, label: id });
      for (const source of previous) {
        for (const target of current) edges.push({ source, target });
      }
      previous = current;
    }
    return { nodes, edges };
  }

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['basic', 'cloze', 'markmap'] as const)(
    'exports the %s deck within the export limit',
    async (cardType) => {
      const { result } = await runExport(storedLattice(40), cardType);

      expect(result.buffer.length).toBeGreaterThan(0);
      expect(result.buffer.length).toBeLessThan(MAX_MINDMAP_EXPORT_CHARS);
    },
    15_000
  );
});
