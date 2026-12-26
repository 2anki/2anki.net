import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NotAPowerPointFileError } from './ConvertPPTToPDF';

// My decks tells this refusal apart by matching this text in the job's
// failure reason, which stores the server message as is.
function readWebMarker(name: string): string | undefined {
  const source = readFileSync(
    join(
      __dirname,
      '../../../../web/src/pages/DownloadsPage/components/ConversionResult/ConversionResult.tsx'
    ),
    'utf8'
  );
  return new RegExp(`const ${name} = "([^"]+)";`).exec(source)?.[1];
}

describe('not a PowerPoint marker, server and web', () => {
  it('the server message carries the web marker NOT_A_POWERPOINT_MARKER', () => {
    const marker = readWebMarker('NOT_A_POWERPOINT_MARKER');

    expect(marker).toEqual(expect.any(String));
    expect(new NotAPowerPointFileError().message).toContain(marker);
  });
});
