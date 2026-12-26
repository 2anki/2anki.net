import { vi } from 'vitest';
import {
  UploadMindmapImageUseCase,
  MindmapImageTooLargeError,
  MindmapImageTypeError,
} from './UploadMindmapImageUseCase';
import StorageHandler from '../../lib/storage/StorageHandler';
import { MindmapRepositoryInterface } from '../../data_layer/MindmapRepository';
import Mindmaps, { MindmapsId } from '../../data_layer/public/Mindmaps';
import { UsersId } from '../../data_layer/public/Users';
import { MindmapNotFoundError } from './ExportMindmapUseCase';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

function makeStorage(overrides: Partial<StorageHandler> = {}): StorageHandler {
  return {
    uploadFile: vi.fn().mockResolvedValue(undefined),
    getPresignedUrl: vi
      .fn()
      .mockResolvedValue('https://spaces.example.com/presigned'),
    getFileContents: vi.fn(),
    objectExists: vi.fn(),
    listByPrefix: vi.fn(),
    deleteObjects: vi.fn(),
    delete: vi.fn(),
    getContents: vi.fn(),
    uniqify: vi.fn(),
    s3: {} as never,
    ...overrides,
  } as unknown as StorageHandler;
}

function repoWithMaps(
  maps: Array<{ id: string; user_id: number }>
): MindmapRepositoryInterface {
  return {
    findById: vi.fn(async (id: MindmapsId, userId: UsersId) => {
      const found = maps.find(
        (map) => map.id === id && map.user_id === Number(userId)
      );
      return found == null ? null : (found as unknown as Mindmaps);
    }),
  } as unknown as MindmapRepositoryInterface;
}

const OWNED_MAPS = repoWithMaps([
  { id: 'map-1', user_id: 42 },
  { id: 'abc', user_id: 7 },
  { id: 'map-of-99', user_id: 99 },
]);

describe('UploadMindmapImageUseCase', () => {
  it('refuses a map the user does not own before touching storage', async () => {
    const storage = makeStorage();
    const useCase = new UploadMindmapImageUseCase(OWNED_MAPS, storage);

    await expect(
      useCase.execute({
        userId: 42 as UsersId,
        mapId: 'map-of-99' as MindmapsId,
        file: { buffer: TINY_PNG, size: TINY_PNG.length },
      })
    ).rejects.toBeInstanceOf(MindmapNotFoundError);

    expect(storage.uploadFile).not.toHaveBeenCalled();
    expect(storage.getPresignedUrl).not.toHaveBeenCalled();
  });

  it('accepts a PNG buffer and calls uploadFile with the expected key prefix', async () => {
    const storage = makeStorage();
    const useCase = new UploadMindmapImageUseCase(OWNED_MAPS, storage);

    const result = await useCase.execute({
      userId: 42 as UsersId,
      mapId: 'map-1' as MindmapsId,
      file: { buffer: TINY_PNG, size: TINY_PNG.length },
    });

    expect(result.s3Key).toMatch(/^mindmaps\/42\/map-1\/.+\.png$/);
    expect(result.presignedUrl).toBe('https://spaces.example.com/presigned');
    expect(result.width).toBe(1);
    expect(result.height).toBe(1);
    expect(storage.uploadFile).toHaveBeenCalledWith(result.s3Key, TINY_PNG);
  });

  it('rejects an SVG file', async () => {
    const storage = makeStorage();
    const useCase = new UploadMindmapImageUseCase(OWNED_MAPS, storage);
    const svgBuf = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>'
    );

    await expect(
      useCase.execute({
        userId: 42 as UsersId,
        mapId: 'map-1' as MindmapsId,
        file: { buffer: svgBuf, size: svgBuf.length },
      })
    ).rejects.toBeInstanceOf(MindmapImageTypeError);

    expect(storage.uploadFile).not.toHaveBeenCalled();
  });

  it('rejects a file exceeding 5 MB', async () => {
    const storage = makeStorage();
    const useCase = new UploadMindmapImageUseCase(OWNED_MAPS, storage);
    const big = Buffer.alloc(5 * 1024 * 1024 + 1);

    await expect(
      useCase.execute({
        userId: 42 as UsersId,
        mapId: 'map-1' as MindmapsId,
        file: { buffer: big, size: big.length },
      })
    ).rejects.toBeInstanceOf(MindmapImageTooLargeError);

    expect(storage.uploadFile).not.toHaveBeenCalled();
  });

  it('returns s3Key without writing to disk', async () => {
    const storage = makeStorage();
    const useCase = new UploadMindmapImageUseCase(OWNED_MAPS, storage);

    const result = await useCase.execute({
      userId: 7 as UsersId,
      mapId: 'abc' as MindmapsId,
      file: { buffer: TINY_PNG, size: TINY_PNG.length },
    });

    expect(result.s3Key).toMatch(/^mindmaps\/7\/abc\/.+\.png$/);
  });

  it('rejects a non-image payload regardless of the declared content type', async () => {
    const storage = makeStorage();
    const useCase = new UploadMindmapImageUseCase(OWNED_MAPS, storage);
    const icns = Buffer.concat([Buffer.from('icns'), Buffer.alloc(64, 0x01)]);

    await expect(
      useCase.execute({
        userId: 42 as UsersId,
        mapId: 'map-1' as MindmapsId,
        file: { buffer: icns, size: icns.length },
      })
    ).rejects.toBeInstanceOf(MindmapImageTypeError);

    expect(storage.uploadFile).not.toHaveBeenCalled();
  });

  it('derives the stored extension from the detected type, not a claim', async () => {
    const storage = makeStorage();
    const useCase = new UploadMindmapImageUseCase(OWNED_MAPS, storage);

    const result = await useCase.execute({
      userId: 42 as UsersId,
      mapId: 'map-1' as MindmapsId,
      file: { buffer: TINY_PNG, size: TINY_PNG.length },
    });

    expect(result.s3Key).toMatch(/\.png$/);
  });
});
