import { vi, type Mock } from 'vitest';
import {
  ResolveMcpDeckDownloadUseCase,
  DeckPresigner,
  MCP_DECK_DOWNLOAD_FAILED_MESSAGE,
} from './ResolveMcpDeckDownloadUseCase';
import { HttpCodedError } from '../../lib/errors/HttpCodedError';
import { IUploadRepository } from '../../data_layer/UploadRespository';
import Uploads, { UploadsId } from '../../data_layer/public/Uploads';

function makeRow(overrides: Partial<Uploads> = {}): Uploads {
  return {
    id: 1 as UploadsId,
    owner: 42,
    key: 'owner-42-deck.apkg',
    filename: 'Pharmacology.apkg',
    object_id: 'obj-1',
    size_mb: 2,
    created_at: new Date('2026-07-19T00:00:00Z'),
    source: 'app',
    dedupe_key: null,
    dropped_image_count: null,
    image_drop_reason: null,
    empty_back_count: null,
    cards_held_back: null,
    skipped_ai_files: null,
    ...overrides,
  };
}

function makeUseCase(overrides: {
  findConnectorDeckByObjectId?: Mock;
  getPresignedUrl?: DeckPresigner['getPresignedUrl'];
}) {
  const findConnectorDeckByObjectId =
    overrides.findConnectorDeckByObjectId ?? vi.fn(async () => makeRow());
  const uploads = {
    findConnectorDeckByObjectId,
  } as unknown as IUploadRepository;
  const getPresignedUrl =
    overrides.getPresignedUrl ??
    vi.fn(async () => 'https://spaces.example/signed');
  const storage: DeckPresigner = { getPresignedUrl };
  return {
    useCase: new ResolveMcpDeckDownloadUseCase(uploads, storage),
    findConnectorDeckByObjectId,
    getPresignedUrl,
  };
}

describe('ResolveMcpDeckDownloadUseCase', () => {
  it('presigns the row key with a 300s TTL and the filename disposition', async () => {
    const { useCase, getPresignedUrl } = makeUseCase({});
    const result = await useCase.resolve('obj-1');
    expect(result).toEqual({
      kind: 'redirect',
      url: 'https://spaces.example/signed',
      owner: 42,
    });
    expect(getPresignedUrl).toHaveBeenCalledWith(
      'owner-42-deck.apkg',
      300,
      'Pharmacology.apkg'
    );
  });

  it('falls back to deck.apkg for the disposition when the filename is null', async () => {
    const { useCase, getPresignedUrl } = makeUseCase({
      findConnectorDeckByObjectId: vi.fn(async () =>
        makeRow({ filename: null })
      ),
    });
    await useCase.resolve('obj-1');
    expect(getPresignedUrl).toHaveBeenCalledWith(
      'owner-42-deck.apkg',
      300,
      'deck.apkg'
    );
  });

  it('returns not_found when the row is missing', async () => {
    const { useCase, getPresignedUrl } = makeUseCase({
      findConnectorDeckByObjectId: vi.fn(async () => null),
    });
    const result = await useCase.resolve('obj-1');
    expect(result).toEqual({ kind: 'not_found' });
    expect(getPresignedUrl).not.toHaveBeenCalled();
  });

  it('returns not_found without presigning when the key is null', async () => {
    const { useCase, getPresignedUrl } = makeUseCase({
      findConnectorDeckByObjectId: vi.fn(async () =>
        makeRow({ key: null as unknown as string })
      ),
    });
    const result = await useCase.resolve('obj-1');
    expect(result).toEqual({ kind: 'not_found' });
    expect(getPresignedUrl).not.toHaveBeenCalled();
  });

  describe('when resolving fails', () => {
    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([
      [
        'the lookup',
        {
          findConnectorDeckByObjectId: vi.fn(async () => {
            throw new Error(
              "select * from uploads where object_id = 'obj-1' - Connection terminated unexpectedly"
            );
          }),
        },
      ],
      [
        'presigning',
        {
          getPresignedUrl: async () => {
            throw new Error('connect ECONNREFUSED 169.254.169.254:80');
          },
        },
      ],
    ])(
      'throws a generic coded 500 when %s rejects',
      async (_step, overrides) => {
        const { useCase } = makeUseCase(overrides);
        const failure = useCase.resolve('obj-1');
        await expect(failure).rejects.toBeInstanceOf(HttpCodedError);
        await expect(failure).rejects.toMatchObject({
          status: 500,
          code: 'unknown',
          message: MCP_DECK_DOWNLOAD_FAILED_MESSAGE,
        });
      }
    );

    it('logs the cause with the object id hidden', async () => {
      const { useCase } = makeUseCase({
        findConnectorDeckByObjectId: vi.fn(async () => {
          throw new Error(
            "select * from uploads where object_id = 'obj-1' - Connection terminated unexpectedly"
          );
        }),
      });
      await expect(useCase.resolve('obj-1')).rejects.toBeInstanceOf(
        HttpCodedError
      );
      expect(console.error).toHaveBeenCalledWith(
        '[mcp-deck-download] resolving the deck failed',
        expect.objectContaining({
          name: 'Error',
          message:
            "select * from uploads where object_id = '[object-id]' - Connection terminated unexpectedly",
        })
      );
    });
  });
});
