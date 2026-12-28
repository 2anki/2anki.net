import { vi } from 'vitest';

import {
  UpdateMindmapUseCase,
  MAX_LINKS_PER_NODE,
} from './UpdateMindmapUseCase';
import { MindmapRepositoryInterface } from '../../data_layer/MindmapRepository';
import { MindmapsId } from '../../data_layer/public/Mindmaps';
import { UsersId } from '../../data_layer/public/Users';
import { MindmapData } from './MindmapData';

function emptyRepo(): MindmapRepositoryInterface {
  return {
    create: vi.fn(),
    findById: vi.fn().mockResolvedValue(null),
    findByUserId: vi.fn(),
    update: vi.fn().mockResolvedValue(null),
    delete: vi.fn(),
    countByUserId: vi.fn(),
  };
}

const distinctNodes = Array.from({ length: 10 }, (_, i) => ({
  id: String(i),
  label: `N${i}`,
}));

const everyPair = distinctNodes.flatMap((source) =>
  distinctNodes
    .filter((target) => target.id !== source.id)
    .map((target) => ({ source: source.id, target: target.id }))
);

function save(data: MindmapData) {
  const repo = emptyRepo();
  const saving = new UpdateMindmapUseCase(repo).execute({
    id: 'map-1' as MindmapsId,
    userId: 1 as UsersId,
    data,
    user: { patreon: true },
    subscriptions: [],
    isPaying: false,
  });
  return { repo, saving };
}

describe('UpdateMindmapUseCase links on a map that repeats a node', () => {
  it('does not raise the link allowance for copies of one node', async () => {
    const copies = Array.from({ length: 1_000 }, () => ({
      id: '0',
      label: 'N0',
    }));
    const edges = everyPair.slice(
      0,
      distinctNodes.length * MAX_LINKS_PER_NODE + 1
    );

    const { repo, saving } = save({
      nodes: [...distinctNodes, ...copies],
      edges,
    });

    await expect(saving).rejects.toMatchObject({
      status: 400,
      code: 'mindmap_too_many_links',
    });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('still saves the same links on the map with each node once', async () => {
    const edges = everyPair.slice(0, distinctNodes.length * MAX_LINKS_PER_NODE);

    const { repo, saving } = save({ nodes: distinctNodes, edges });
    await saving;

    expect(repo.update).toHaveBeenCalledTimes(1);
  });
});
