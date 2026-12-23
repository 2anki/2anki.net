import { vi, type Mock } from 'vitest';
import { collectMindmapImages } from './collectMindmapImages';
import { MindmapData } from './MindmapData';
import StorageHandler from '../../lib/storage/StorageHandler';
import { MindmapsId } from '../../data_layer/public/Mindmaps';
import { UsersId } from '../../data_layer/public/Users';

const OWNER = { userId: 1 as UsersId, mapId: 'map-1' as MindmapsId };

function makeStorage(files: Record<string, Buffer> = {}): StorageHandler {
  return {
    getFileContents: vi.fn().mockImplementation(async (key: string) => {
      const body = files[key];
      return { Body: body };
    }),
    uploadFile: vi.fn(),
    getPresignedUrl: vi.fn(),
    objectExists: vi.fn(),
    listByPrefix: vi.fn(),
    deleteObjects: vi.fn(),
    delete: vi.fn(),
    getContents: vi.fn(),
    uniqify: vi.fn(),
    s3: {} as never,
  } as unknown as StorageHandler;
}

function nodeWithImage(id: string, url: string) {
  return { id, label: '', image: { url, width: 10, height: 10 } };
}

describe('collectMindmapImages', () => {
  it('returns an empty array when no nodes have images', async () => {
    const data: MindmapData = {
      nodes: [{ id: 'a', label: 'plain' }],
      edges: [],
    };
    const result = await collectMindmapImages(data, makeStorage(), OWNER);
    expect(result).toEqual([]);
  });

  it('fetches each referenced s3Key and returns buffer with filename', async () => {
    const fakePng = Buffer.from('fake-png');
    const storage = makeStorage({ 'mindmaps/1/map-1/foo.png': fakePng });
    const data: MindmapData = {
      nodes: [nodeWithImage('a', 'mindmaps/1/map-1/foo.png')],
      edges: [],
    };

    const result = await collectMindmapImages(data, storage, OWNER);
    expect(result).toHaveLength(1);
    expect(result[0].filename).toBe('foo.png');
    expect(result[0].buffer).toEqual(fakePng);
  });

  it('deduplicates nodes that share the same s3 key', async () => {
    const fakePng = Buffer.from('fake-png');
    const storage = makeStorage({ 'mindmaps/1/map-1/foo.png': fakePng });
    const url = 'mindmaps/1/map-1/foo.png';
    const data: MindmapData = {
      nodes: [nodeWithImage('a', url), nodeWithImage('b', url)],
      edges: [],
    };

    const result = await collectMindmapImages(data, storage, OWNER);
    expect(result).toHaveLength(1);
  });

  it('skips missing images (url null or missing flag)', async () => {
    const data: MindmapData = {
      nodes: [
        {
          id: 'a',
          label: '',
          image: { url: null, width: 10, height: 10, missing: true },
        },
      ],
      edges: [],
    };

    const result = await collectMindmapImages(data, makeStorage(), OWNER);
    expect(result).toEqual([]);
  });

  it('skips images where S3 returns no body', async () => {
    const storage = makeStorage({});
    const data: MindmapData = {
      nodes: [nodeWithImage('a', 'mindmaps/1/map-1/missing.png')],
      edges: [],
    };

    const result = await collectMindmapImages(data, storage, OWNER);
    expect(result).toEqual([]);
  });

  it('skips images where getFileContents throws', async () => {
    const storage = makeStorage();
    (storage.getFileContents as Mock).mockRejectedValue(new Error('S3 down'));
    const data: MindmapData = {
      nodes: [nodeWithImage('a', 'mindmaps/1/map-1/img.png')],
      edges: [],
    };

    const result = await collectMindmapImages(data, storage, OWNER);
    expect(result).toEqual([]);
  });

  it.each([
    ['another user', 'mindmaps/99/other-map/uuid.png'],
    ['another map of the same user', 'mindmaps/1/other-map/uuid.png'],
    ['dot segments', 'mindmaps/1/map-1/../../99/other-map/uuid.png'],
    ['a single dot segment', 'mindmaps/1/map-1/./uuid.png'],
    [
      'encoded dot segments',
      'mindmaps/1/map-1/%2e%2e/%2e%2e/99/other-map/uuid.png',
    ],
    [
      'an encoded slash',
      'mindmaps/1/map-1/..%2F..%2F99%2Fother-map%2Fuuid.png',
    ],
    ['a backslash', 'mindmaps/1/map-1/..\\..\\99\\uuid.png'],
    ['an absolute path', '/mindmaps/99/other-map/uuid.png'],
    ['a full URL', 'https://bucket.example.com/mindmaps/99/other-map/uuid.png'],
  ])('does not download or bundle a key naming %s', async (_label, key) => {
    const storage = makeStorage({ [key]: Buffer.from('someone-elses-png') });
    const data: MindmapData = {
      nodes: [nodeWithImage('a', key)],
      edges: [],
    };

    const result = await collectMindmapImages(data, storage, OWNER);

    expect(result).toEqual([]);
    expect(storage.getFileContents).not.toHaveBeenCalled();
  });
});
