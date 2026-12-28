import {
  CensusAllowance,
  censusUploadedFile,
} from '../../infrastracture/adapters/fileConversion/documentStructureCensus';
import { logFileLabel } from '../../lib/logging/logFileLabel';
import { READING_MAX_FILES } from './readEmptyUpload';

export interface CensusLogInput {
  originalname: string;
  buffer: Buffer;
}

export async function logUploadCensuses(
  files: CensusLogInput[],
  owner: string
): Promise<void> {
  const allowance = new CensusAllowance(owner);
  for (const file of files.slice(0, READING_MAX_FILES)) {
    const census = await censusUploadedFile(file, allowance);
    if (census != null) {
      console.info(
        `  census=${JSON.stringify(census)} file=${logFileLabel(file.originalname)}`
      );
    }
  }
}
