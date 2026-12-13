import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PDF_EXCEEDS_MAX_PAGE_LIMIT } from './convertPDFToImages';

// My decks words the page-limit refusal in the reader's language by matching
// this text in the job's failure reason, which stores the server message as is.
function readWebMarker(): string | undefined {
  const source = readFileSync(
    join(
      __dirname,
      '../../../../web/src/pages/DownloadsPage/components/ConversionResult/ConversionResult.tsx'
    ),
    'utf8'
  );
  return /const PDF_PAGE_LIMIT_MARKER = '([^']+)';/.exec(source)?.[1];
}

describe('page limit marker, server and web', () => {
  it('the server message carries the web marker', () => {
    const marker = readWebMarker();
    expect(marker).toEqual(expect.any(String));
    expect(PDF_EXCEEDS_MAX_PAGE_LIMIT).toContain(marker);
  });
});
