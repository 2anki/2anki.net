import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConversionTimedOutError } from '../../lib/workerTermination';
import { jobFailureReasonFromError } from './jobFailureReason';

// My decks translates a conversion stopped at the run limit by matching this
// text in the job's failure reason, which stores the server message as is.
describe('time budget marker, server and web', () => {
  it('the server message carries the web marker', () => {
    const source = readFileSync(
      join(
        __dirname,
        '../../../web/src/pages/DownloadsPage/components/ConversionResult/ConversionResult.tsx'
      ),
      'utf8'
    );
    const marker = /const TIME_BUDGET_MARKER = '([^']+)';/.exec(source)?.[1];

    expect(marker).toEqual(expect.any(String));
    expect(jobFailureReasonFromError(new ConversionTimedOutError(1))).toContain(
      marker
    );
  });
});
