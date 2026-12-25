import StorageHandler from '../../lib/storage/StorageHandler';
import {
  IoDraftImageTypeError,
  UploadIoDraftImageUseCase,
} from './UploadIoDraftImageUseCase';

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const PDF_BYTES = Buffer.from('%PDF-1.4\n%fake pdf body\n');

function buildStorage() {
  const uploadFile = vi.fn().mockResolvedValue(undefined);
  const getPresignedUrl = vi
    .fn()
    .mockImplementation(async (key: string) => `https://signed.test/${key}`);
  const storage = { uploadFile, getPresignedUrl } as unknown as StorageHandler;
  return { storage, uploadFile, getPresignedUrl };
}

describe('UploadIoDraftImageUseCase', () => {
  it('refuses PDF bytes and uploads nothing', async () => {
    const { storage, uploadFile } = buildStorage();
    const useCase = new UploadIoDraftImageUseCase(storage);

    await expect(useCase.execute(7, PDF_BYTES)).rejects.toBeInstanceOf(
      IoDraftImageTypeError
    );
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it('returns the same key it uploaded and signed', async () => {
    const { storage, uploadFile, getPresignedUrl } = buildStorage();
    const useCase = new UploadIoDraftImageUseCase(storage);

    const result = await useCase.execute(7, PNG_BYTES);

    expect(result.s3Key).toMatch(/^io-drafts\/7\/[0-9a-f-]{36}\.png$/);
    expect(uploadFile).toHaveBeenCalledWith(result.s3Key, PNG_BYTES);
    expect(getPresignedUrl).toHaveBeenCalledWith(result.s3Key);
    expect(result.presignedUrl).toBe(`https://signed.test/${result.s3Key}`);
  });
});
