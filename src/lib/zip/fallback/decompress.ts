import { RecoveredArchive } from './types';
import { unpack, UnpackLimits } from './unpack';
import { writeFile } from './writeFile';

export function decompress(
  byteArray: Uint8Array,
  limits: Pick<
    UnpackLimits,
    'maxBytes' | 'maxEntries' | 'maxTotalEntries' | 'timeoutMs'
  >
): Promise<RecoveredArchive> {
  const { workspace, filePath } = writeFile(byteArray);
  return unpack(filePath, workspace.location, limits);
}
