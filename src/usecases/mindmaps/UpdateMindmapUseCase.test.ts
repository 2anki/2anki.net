import { vi, type Mock } from 'vitest';
import {
  UpdateMindmapUseCase,
  MindmapLimitError,
  MAX_LINKS_PER_NODE,
  FREE_NODE_LIMIT,
  SUBSCRIBER_NODE_LIMIT,
} from './UpdateMindmapUseCase';
import { MindmapRepositoryInterface } from '../../data_layer/MindmapRepository';
import Mindmaps, { MindmapsId } from '../../data_layer/public/Mindmaps';
import { MindmapData } from './MindmapData';
import { UsersId } from '../../data_layer/public/Users';

function makeMap(nodeCount: number): Mindmaps {
  const nodes = Array.from({ length: nodeCount }, (_, i) => ({
    id: String(i),
    label: `Node ${i}`,
  }));
  return {
    id: 'map-1' as MindmapsId,
    user_id: 1 as UsersId,
    title: 'Test',
    data: { nodes, edges: [] },
    created_at: new Date(),
    updated_at: new Date(),
  };
}

function makeRepo(
  updatedMap: Mindmaps | null = null
): MindmapRepositoryInterface {
  return {
    create: vi.fn(),
    findById: vi.fn(),
    findByUserId: vi.fn(),
    update: vi.fn().mockResolvedValue(updatedMap),
    delete: vi.fn(),
    countByUserId: vi.fn(),
  };
}

const FREE_USER = { patreon: false };
const PAID_USER = { patreon: true };

describe('UpdateMindmapUseCase', () => {
  it('updates map for free user within node cap', async () => {
    const updated = makeMap(10);
    const repo = makeRepo(updated);
    const useCase = new UpdateMindmapUseCase(repo);

    const data: MindmapData = {
      nodes: Array.from({ length: 10 }, (_, i) => ({
        id: String(i),
        label: `N${i}`,
      })),
      edges: [],
    };

    const result = await useCase.execute({
      id: 'map-1' as MindmapsId,
      userId: 1 as UsersId,
      data,
      user: FREE_USER,
      subscriptions: [],
      isPaying: false,
    });

    expect((result?.data as MindmapData).nodes.length).toBe(10);
    expect(repo.update).toHaveBeenCalled();
  });

  it('throws MindmapLimitError for free user exceeding 50 nodes', async () => {
    const repo = makeRepo(null);
    const useCase = new UpdateMindmapUseCase(repo);

    const data: MindmapData = {
      nodes: Array.from({ length: 51 }, (_, i) => ({
        id: String(i),
        label: `N${i}`,
      })),
      edges: [],
    };

    await expect(
      useCase.execute({
        id: 'map-1' as MindmapsId,
        userId: 1 as UsersId,
        data,
        user: FREE_USER,
        subscriptions: [],
        isPaying: false,
      })
    ).rejects.toEqual(new MindmapLimitError(FREE_NODE_LIMIT));
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('allows paid user to exceed 50 nodes', async () => {
    const bigMap = makeMap(100);
    const repo = makeRepo(bigMap);
    const useCase = new UpdateMindmapUseCase(repo);

    const data: MindmapData = {
      nodes: Array.from({ length: 100 }, (_, i) => ({
        id: String(i),
        label: `N${i}`,
      })),
      edges: [],
    };

    const result = await useCase.execute({
      id: 'map-1' as MindmapsId,
      userId: 1 as UsersId,
      data,
      user: PAID_USER,
      subscriptions: [],
      isPaying: true,
    });

    expect((result?.data as MindmapData).nodes.length).toBe(100);
    expect(repo.update).toHaveBeenCalled();
  });

  it('lets a lifetime user save past the subscriber node cap', async () => {
    const nodeCount = SUBSCRIBER_NODE_LIMIT + 1;
    const repo = makeRepo(makeMap(nodeCount));
    const useCase = new UpdateMindmapUseCase(repo);

    const data: MindmapData = {
      nodes: Array.from({ length: nodeCount }, (_, i) => ({
        id: String(i),
        label: `N${i}`,
      })),
      edges: [],
    };

    const result = await useCase.execute({
      id: 'map-1' as MindmapsId,
      userId: 1 as UsersId,
      data,
      user: PAID_USER,
      subscriptions: [],
      isPaying: false,
    });

    expect((result?.data as MindmapData).nodes.length).toBe(nodeCount);
    expect(repo.update).toHaveBeenCalled();
  });

  it('allows exactly 50 nodes for free user', async () => {
    const map50 = makeMap(50);
    const repo = makeRepo(map50);
    const useCase = new UpdateMindmapUseCase(repo);

    const data: MindmapData = {
      nodes: Array.from({ length: 50 }, (_, i) => ({
        id: String(i),
        label: `N${i}`,
      })),
      edges: [],
    };

    const result = await useCase.execute({
      id: 'map-1' as MindmapsId,
      userId: 1 as UsersId,
      data,
      user: FREE_USER,
      subscriptions: [],
      isPaying: false,
    });

    expect((result?.data as MindmapData).nodes.length).toBe(50);
  });

  it('lets a paying subscriber exceed the free node cap', async () => {
    const map = makeMap(120);
    const repo = makeRepo(map);
    const useCase = new UpdateMindmapUseCase(repo);

    const data: MindmapData = {
      nodes: Array.from({ length: 120 }, (_, i) => ({
        id: String(i),
        label: `N${i}`,
      })),
      edges: [],
    };

    const result = await useCase.execute({
      id: 'map-1' as MindmapsId,
      userId: 1 as UsersId,
      data,
      user: FREE_USER,
      subscriptions: [],
      isPaying: true,
    });

    expect((result?.data as MindmapData).nodes.length).toBe(120);
    expect(repo.update).toHaveBeenCalled();
  });

  it('throws MindmapLimitError carrying 250 when a subscriber exceeds the subscriber node cap', async () => {
    const repo = makeRepo(null);
    const useCase = new UpdateMindmapUseCase(repo);

    const data: MindmapData = {
      nodes: Array.from({ length: SUBSCRIBER_NODE_LIMIT + 1 }, (_, i) => ({
        id: String(i),
        label: `N${i}`,
      })),
      edges: [],
    };

    await expect(
      useCase.execute({
        id: 'map-1' as MindmapsId,
        userId: 1 as UsersId,
        data,
        user: FREE_USER,
        subscriptions: [],
        isPaying: true,
      })
    ).rejects.toEqual(new MindmapLimitError(SUBSCRIBER_NODE_LIMIT));
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('strips presigned URL back to s3Key before persisting', async () => {
    const baseKey = 'mindmaps/1/map-1/uuid.png';
    const presigned = `https://bucket.spaces.digitaloceanspaces.com/${baseKey}?X-Amz-Signature=abc`;
    const repo = makeRepo(makeMap(1));
    const useCase = new UpdateMindmapUseCase(repo);

    await useCase.execute({
      id: 'map-1' as MindmapsId,
      userId: 1 as UsersId,
      data: {
        nodes: [
          {
            id: 'a',
            label: 'n',
            image: { url: presigned, width: 10, height: 10 },
          },
        ],
        edges: [],
      },
      user: FREE_USER,
      subscriptions: [],
      isPaying: false,
    });

    const saved = (repo.update as Mock).mock.calls[0][2] as {
      data: MindmapData;
    };
    const savedImage = saved.data.nodes[0].image!;
    expect(savedImage.url).toBe(baseKey);
  });

  it('strips legacy /api/mindmaps/images/ URL and marks as missing', async () => {
    const repo = makeRepo(makeMap(1));
    const useCase = new UpdateMindmapUseCase(repo);

    await useCase.execute({
      id: 'map-1' as MindmapsId,
      userId: 1 as UsersId,
      data: {
        nodes: [
          {
            id: 'a',
            label: 'n',
            image: {
              url: '/api/mindmaps/images/1/map-1/old.png',
              width: 10,
              height: 10,
            },
          },
        ],
        edges: [],
      },
      user: FREE_USER,
      subscriptions: [],
      isPaying: false,
    });

    const saved = (repo.update as Mock).mock.calls[0][2] as {
      data: MindmapData;
    };
    const savedImage = saved.data.nodes[0].image!;
    expect(savedImage.url).toBeNull();
    expect(savedImage.missing).toBe(true);
  });

  it('keeps a bare s3Key unchanged', async () => {
    const repo = makeRepo(makeMap(1));
    const useCase = new UpdateMindmapUseCase(repo);

    await useCase.execute({
      id: 'map-1' as MindmapsId,
      userId: 1 as UsersId,
      data: {
        nodes: [
          {
            id: 'a',
            label: 'n',
            image: { url: 'mindmaps/1/map-1/uuid.png', width: 10, height: 10 },
          },
        ],
        edges: [],
      },
      user: FREE_USER,
      subscriptions: [],
      isPaying: false,
    });

    const saved = (repo.update as Mock).mock.calls[0][2] as {
      data: MindmapData;
    };
    const savedImage = saved.data.nodes[0].image!;
    expect(savedImage.url).toBe('mindmaps/1/map-1/uuid.png');
  });

  it('drops edges referencing a missing node id before persisting', async () => {
    const repo = makeRepo(makeMap(2));
    const useCase = new UpdateMindmapUseCase(repo);

    await useCase.execute({
      id: 'map-1' as MindmapsId,
      userId: 1 as UsersId,
      data: {
        nodes: [
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
        ],
        edges: [
          { source: 'a', target: 'b' },
          { source: 'a', target: 'ghost' },
          { source: 'ghost', target: 'b' },
        ],
      },
      user: FREE_USER,
      subscriptions: [],
      isPaying: false,
    });

    const saved = (repo.update as Mock).mock.calls[0][2] as {
      data: MindmapData;
    };
    expect(saved.data.edges).toEqual([{ source: 'a', target: 'b' }]);
  });

  it('rejects cross-tenant s3Key: key for user 99 in map belonging to user 1', async () => {
    const repo = makeRepo(makeMap(1));
    const useCase = new UpdateMindmapUseCase(repo);

    await useCase.execute({
      id: 'map-1' as MindmapsId,
      userId: 1 as UsersId,
      data: {
        nodes: [
          {
            id: 'a',
            label: 'n',
            image: {
              url: 'mindmaps/99/other-map/uuid.png',
              width: 10,
              height: 10,
            },
          },
        ],
        edges: [],
      },
      user: FREE_USER,
      subscriptions: [],
      isPaying: false,
    });

    const saved = (repo.update as Mock).mock.calls[0][2] as {
      data: MindmapData;
    };
    const savedImage = saved.data.nodes[0].image!;
    expect(savedImage.url).toBeNull();
    expect(savedImage.missing).toBe(true);
  });

  it('rejects cross-tenant presigned URL: key prefix for user 99', async () => {
    const presigned =
      'https://bucket.spaces.digitaloceanspaces.com/mindmaps/99/other-map/uuid.png?X-Amz-Signature=abc';
    const repo = makeRepo(makeMap(1));
    const useCase = new UpdateMindmapUseCase(repo);

    await useCase.execute({
      id: 'map-1' as MindmapsId,
      userId: 1 as UsersId,
      data: {
        nodes: [
          {
            id: 'a',
            label: 'n',
            image: { url: presigned, width: 10, height: 10 },
          },
        ],
        edges: [],
      },
      user: FREE_USER,
      subscriptions: [],
      isPaying: false,
    });

    const saved = (repo.update as Mock).mock.calls[0][2] as {
      data: MindmapData;
    };
    const savedImage = saved.data.nodes[0].image!;
    expect(savedImage.url).toBeNull();
    expect(savedImage.missing).toBe(true);
  });

  it.each([
    ['dot segments', 'mindmaps/1/map-1/../../99/other-map/uuid.png'],
    [
      'encoded dot segments',
      'mindmaps/1/map-1/%2e%2e/%2e%2e/99/other-map/uuid.png',
    ],
    [
      'dot segments in a presigned URL',
      'https://bucket.spaces.digitaloceanspaces.com/mindmaps/1/map-1/../../99/other-map/uuid.png?X-Amz-Signature=abc',
    ],
  ])('marks a key with %s as missing', async (_label, url) => {
    const repo = makeRepo(makeMap(1));
    const useCase = new UpdateMindmapUseCase(repo);

    await useCase.execute({
      id: 'map-1' as MindmapsId,
      userId: 1 as UsersId,
      data: {
        nodes: [{ id: 'a', label: 'n', image: { url, width: 10, height: 10 } }],
        edges: [],
      },
      user: FREE_USER,
      subscriptions: [],
      isPaying: false,
    });

    const saved = (repo.update as Mock).mock.calls[0][2] as {
      data: MindmapData;
    };
    expect(saved.data.nodes[0].image).toEqual({
      url: null,
      width: 10,
      height: 10,
      missing: true,
    });
  });
});

describe('UpdateMindmapUseCase links', () => {
  const nodes = Array.from({ length: 10 }, (_, i) => ({
    id: String(i),
    label: `N${i}`,
  }));
  const everyPair = nodes.flatMap((source) =>
    nodes
      .filter((target) => target.id !== source.id)
      .map((target) => ({ source: source.id, target: target.id }))
  );

  function save(edges: MindmapData['edges'], user = FREE_USER) {
    const repo = makeRepo(makeMap(nodes.length));
    const saving = new UpdateMindmapUseCase(repo).execute({
      id: 'map-1' as MindmapsId,
      userId: 1 as UsersId,
      data: { nodes, edges },
      user,
      subscriptions: [],
      isPaying: false,
    });
    return { repo, saving };
  }

  it('saves a link the map repeats once', async () => {
    const { repo, saving } = save([
      { source: '0', target: '1' },
      { source: '0', target: '1' },
      { source: '1', target: '2' },
      { source: '0', target: '1' },
    ]);
    await saving;

    const saved = (repo.update as Mock).mock.calls[0][2] as {
      data: MindmapData;
    };
    expect(saved.data.edges).toEqual([
      { source: '0', target: '1' },
      { source: '1', target: '2' },
    ]);
  });

  it.each([
    ['a free account', FREE_USER],
    ['an account without a node limit', PAID_USER],
  ])(
    'refuses %s a map with more links than its nodes allow',
    async (_label, user) => {
      const edges = everyPair.slice(0, nodes.length * MAX_LINKS_PER_NODE + 1);
      const { repo, saving } = save(edges, user);

      await expect(saving).rejects.toMatchObject({
        status: 400,
        code: 'mindmap_too_many_links',
      });
      expect(repo.update).not.toHaveBeenCalled();
    }
  );

  describe('a stored map already over the link limit', () => {
    const storedEdges = everyPair.slice(
      0,
      nodes.length * MAX_LINKS_PER_NODE + 5
    );

    function saveOverStored(
      edges: MindmapData['edges'],
      savedNodes: MindmapData['nodes'] = nodes
    ) {
      const stored = makeMap(nodes.length);
      stored.data = {
        nodes,
        edges: [...storedEdges, storedEdges[0]],
      };
      const repo = makeRepo(stored);
      (repo.findById as Mock).mockResolvedValue(stored);
      const saving = new UpdateMindmapUseCase(repo).execute({
        id: 'map-1' as MindmapsId,
        userId: 1 as UsersId,
        data: { nodes: savedNodes, edges },
        user: FREE_USER,
        subscriptions: [],
        isPaying: false,
      });
      return { repo, saving };
    }

    it('still saves an edit that keeps its links', async () => {
      const { repo, saving } = saveOverStored([...storedEdges, storedEdges[1]]);
      await saving;

      const saved = (repo.update as Mock).mock.calls[0][2] as {
        data: MindmapData;
      };
      expect(saved.data.edges).toEqual(storedEdges);
    });

    it('still saves an edit that removes links', async () => {
      const { repo, saving } = saveOverStored(storedEdges.slice(1));
      await saving;

      const saved = (repo.update as Mock).mock.calls[0][2] as {
        data: MindmapData;
      };
      expect(saved.data.edges).toHaveLength(storedEdges.length - 1);
    });

    it('refuses an edit that adds a link', async () => {
      const added = everyPair[storedEdges.length];
      const { repo, saving } = saveOverStored([...storedEdges, added]);

      await expect(saving).rejects.toMatchObject({
        status: 400,
        code: 'mindmap_too_many_links',
      });
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('refuses a new node with a new link', async () => {
      const grown = [...nodes, { id: '10', label: 'N10' }];
      const edges = [...storedEdges, { source: '0', target: '10' }];
      const { repo, saving } = saveOverStored(edges, grown);

      await expect(saving).rejects.toMatchObject({
        status: 400,
        code: 'mindmap_too_many_links',
      });
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('refuses to shrink, densify and regrow the map past its stored links', async () => {
      const stored = makeMap(nodes.length);
      stored.data = { nodes, edges: storedEdges };
      const repo = makeRepo(stored);
      (repo.findById as Mock).mockImplementation(async () => stored);
      (repo.update as Mock).mockImplementation(
        async (_id, _user, patch: { data: MindmapData }) => {
          stored.data = patch.data;
          return stored;
        }
      );
      const saveMap = (data: MindmapData) =>
        new UpdateMindmapUseCase(repo).execute({
          id: 'map-1' as MindmapsId,
          userId: 1 as UsersId,
          data,
          user: FREE_USER,
          subscriptions: [],
          isPaying: false,
        });

      const kept = nodes.slice(0, nodes.length - 1);
      const keptIds = new Set(kept.map((node) => node.id));
      const keptLinks = storedEdges.filter(
        (edge) => keptIds.has(edge.source) && keptIds.has(edge.target)
      );
      await saveMap({ nodes: kept, edges: keptLinks });

      const regrown = nodes[nodes.length - 1].id;
      const newLinks = kept
        .slice(0, MAX_LINKS_PER_NODE)
        .map((node) => ({ source: regrown, target: node.id }));
      await expect(
        saveMap({ nodes, edges: [...keptLinks, ...newLinks] })
      ).rejects.toMatchObject({ status: 400, code: 'mindmap_too_many_links' });
      expect((stored.data as MindmapData).edges).toEqual(keptLinks);
    });
  });

  it('saves a map at the link limit', async () => {
    const edges = everyPair.slice(0, nodes.length * MAX_LINKS_PER_NODE);
    const { repo, saving } = save(edges);
    await saving;

    const saved = (repo.update as Mock).mock.calls[0][2] as {
      data: MindmapData;
    };
    expect(saved.data.edges).toHaveLength(nodes.length * MAX_LINKS_PER_NODE);
  });
});
