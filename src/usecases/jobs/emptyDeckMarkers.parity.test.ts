import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_DECK_ANSWERS_NOT_LOADED_REASON,
  EMPTY_DECK_NOT_SHARED_REASON,
  EMPTY_DECK_TRUNCATED_REASON,
} from './jobFailureReason';

// My decks picks the localized copy for a Notion empty deck by matching this
// text in the job's failure reason, which stores the server message as is.
function readWebMarker(name: string): string | undefined {
  const source = readFileSync(
    join(
      __dirname,
      '../../../web/src/pages/DownloadsPage/components/ConversionResult/ConversionResult.tsx'
    ),
    'utf8'
  );
  const match = new RegExp(`const ${name} = (?:"([^"]+)"|'([^']+)');`).exec(
    source
  );
  return match?.[1] ?? match?.[2];
}

describe('empty-deck markers, server and web', () => {
  it.each([
    [
      'EMPTY_DECK_ANSWERS_NOT_LOADED_MARKER',
      EMPTY_DECK_ANSWERS_NOT_LOADED_REASON,
    ],
    ['EMPTY_DECK_TRUNCATED_MARKER', EMPTY_DECK_TRUNCATED_REASON],
    ['EMPTY_DECK_NOT_SHARED_MARKER', EMPTY_DECK_NOT_SHARED_REASON],
  ])('the server message carries the web marker %s', (name, message) => {
    expect(readWebMarker(name)).toEqual(expect.any(String));
    expect(message).toContain(readWebMarker(name));
  });
});
