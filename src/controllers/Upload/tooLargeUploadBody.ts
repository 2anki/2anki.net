import type { UploadErrorBody } from '../../types/UploadErrorBody';

export const TOO_LARGE_UPLOAD_BODY: UploadErrorBody = {
  code: 'too_large',
  message:
    'Upload failed — the file is over your plan’s size limit. Try splitting it.',
};
