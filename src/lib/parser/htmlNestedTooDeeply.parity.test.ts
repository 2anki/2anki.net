import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HTML_NESTED_TOO_DEEPLY_REASON } from '../../usecases/jobs/jobFailureReason';

// My decks tells this refusal apart by matching this text in the job's
// failure reason, which stores the server message as is.
function readWebMarker(name: string): string | undefined {
  const source = readFileSync(
    join(
      __dirname,
      '../../../web/src/pages/DownloadsPage/components/ConversionResult/ConversionResult.tsx'
    ),
    'utf8'
  );
  return new RegExp(`const ${name} = '([^']+)';`).exec(source)?.[1];
}

describe('nested too deeply marker, server and web', () => {
  it('the server message carries the web marker NESTED_TOO_DEEPLY_MARKER', () => {
    const marker = readWebMarker('NESTED_TOO_DEEPLY_MARKER');

    expect(marker).toEqual(expect.any(String));
    expect(HTML_NESTED_TOO_DEEPLY_REASON).toContain(marker);
  });
});
