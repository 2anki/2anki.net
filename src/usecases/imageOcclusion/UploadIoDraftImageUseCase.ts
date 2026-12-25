import { randomUUID } from 'node:crypto';

import StorageHandler from '../../lib/storage/StorageHandler';
import { HttpCodedError } from '../../lib/errors/HttpCodedError';
import { detectFileMime } from '../../lib/detectFileMime';

const EXTENSION_BY_DETECTED_TYPE = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
]);

export class IoDraftImageTypeError extends HttpCodedError {
  constructor() {
    super(
      'Only PNG, JPEG, GIF, and WebP images are accepted',
      415,
      'unsupported_format'
    );
  }
}

export interface IoDraftImageUpload {
  s3Key: string;
  presignedUrl: string;
}

export class UploadIoDraftImageUseCase {
  constructor(private readonly storage: StorageHandler) {}

  async execute(userId: number, bytes: Buffer): Promise<IoDraftImageUpload> {
    const detectedType = detectFileMime(bytes);
    const ext =
      detectedType == null
        ? undefined
        : EXTENSION_BY_DETECTED_TYPE.get(detectedType);
    if (ext == null) {
      throw new IoDraftImageTypeError();
    }
    const s3Key = `io-drafts/${userId}/${randomUUID()}${ext}`;
    await this.storage.uploadFile(s3Key, bytes);
    return { s3Key, presignedUrl: await this.storage.getPresignedUrl(s3Key) };
  }
}
