import { isCompressedFile } from '../../lib/storage/checks';
import { hasUnknownExtension } from '../../lib/storage/sniffUpload';

export interface ArchiveCandidate {
  originalname: string;
  key?: string;
}

export function mayBeArchive(file: ArchiveCandidate): boolean {
  return (
    isCompressedFile(file.originalname) ||
    isCompressedFile(file.key) ||
    hasUnknownExtension(file.originalname)
  );
}
