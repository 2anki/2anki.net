import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AiProviderUnavailableError } from './AiProviderUnavailableError';

function readWebMarker(name: string): string | undefined {
  const source = readFileSync(
    join(
      __dirname,
      '../../../../web/src/pages/DownloadsPage/components/ConversionResult/ConversionResult.tsx'
    ),
    'utf8'
  );
  return new RegExp(`const ${name} =\\s*"([^"]+)";`).exec(source)?.[1];
}

describe('AI provider unavailable marker, server and web', () => {
  it('the server message carries the web marker AI_PROVIDER_UNAVAILABLE_MARKER', () => {
    const marker = readWebMarker('AI_PROVIDER_UNAVAILABLE_MARKER');

    expect(marker).toEqual(expect.any(String));
    expect(new AiProviderUnavailableError().message).toContain(marker);
  });
});
