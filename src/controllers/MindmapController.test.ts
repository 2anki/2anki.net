import { vi } from 'vitest';
import { Request, Response } from 'express';
import { MindmapController } from './MindmapController';
import { PythonExitError } from '../lib/anki/buildPythonExitError';
import { UpdateMindmapUseCase } from '../usecases/mindmaps/UpdateMindmapUseCase';

function buildRes(): Response {
  return {
    status: vi.fn().mockReturnThis(),
    setHeader: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
    locals: { owner: 42 },
  } as unknown as Response;
}

describe('MindmapController.exportDeck', () => {
  it('lets a deck-writer crash reach error capture unchanged', async () => {
    const crash = new PythonExitError('The deck writer stopped.', {
      kind: 'unknown',
      rawOutput: "KeyError: 'Front'",
      code: 1,
    });
    const exportUseCase = { execute: vi.fn().mockRejectedValue(crash) };
    const controller = new MindmapController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      exportUseCase as never,
      {} as never,
      {} as never
    );
    const res = buildRes();

    await expect(
      controller.exportDeck(
        { params: { id: 'map-1' }, body: {} } as unknown as Request,
        res
      )
    ).rejects.toBe(crash);
    expect(res.send).not.toHaveBeenCalled();
  });
});

function buildJsonRes(locals: Record<string, unknown>): Response {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    locals: { owner: 42, ...locals },
  } as unknown as Response;
}

function buildUpdateController(repo: { update: ReturnType<typeof vi.fn> }) {
  return new MindmapController(
    {} as never,
    new UpdateMindmapUseCase(repo as never),
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never
  );
}

function mapWithNodes(count: number) {
  return {
    nodes: Array.from({ length: count }, (_, i) => ({
      id: `n${i}`,
      label: `Node ${i}`,
    })),
    edges: [],
  };
}

describe('MindmapController.update', () => {
  it.each([
    { population: 'free', locals: {}, nodeCount: 51, limit: 50 },
    {
      population: 'subscriber',
      locals: { subscriber: true },
      nodeCount: 251,
      limit: 250,
    },
  ])(
    'sends the $population node cap in the 402 body',
    async ({ locals, nodeCount, limit }) => {
      const repo = { update: vi.fn() };
      const res = buildJsonRes(locals);

      await buildUpdateController(repo).update(
        {
          params: { id: 'map-1' },
          body: { data: mapWithNodes(nodeCount) },
        } as unknown as Request,
        res
      );

      expect(res.status).toHaveBeenCalledWith(402);
      expect(res.json).toHaveBeenCalledWith({
        code: 'mindmap_limit',
        message: `Mind map limit reached (${limit})`,
        limit,
      });
      expect(repo.update).not.toHaveBeenCalled();
    }
  );

  it.each([
    { population: 'comp', locals: { ankify_access: true } },
    { population: 'lifetime', locals: { patreon: true } },
  ])('saves a $population map past every cap', async ({ locals }) => {
    const saved = { id: 'map-1' };
    const repo = { update: vi.fn().mockResolvedValue(saved) };
    const res = buildJsonRes(locals);

    await buildUpdateController(repo).update(
      {
        params: { id: 'map-1' },
        body: { data: mapWithNodes(251) },
      } as unknown as Request,
      res
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(saved);
  });

  it('lets a failed save reach the error handler unchanged', async () => {
    const failure = new Error('connection reset');
    const repo = { update: vi.fn().mockRejectedValue(failure) };
    const res = buildJsonRes({});

    await expect(
      buildUpdateController(repo).update(
        {
          params: { id: 'map-1' },
          body: { data: mapWithNodes(3) },
        } as unknown as Request,
        res
      )
    ).rejects.toBe(failure);
    expect(res.json).not.toHaveBeenCalled();
  });
});
