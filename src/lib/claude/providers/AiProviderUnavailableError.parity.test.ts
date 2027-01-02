import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AiProviderChangedError } from './AiProviderChangedError';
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

  it('the changed-provider message carries its own web marker and not the unavailable one', () => {
    const marker = readWebMarker('AI_PROVIDER_CHANGED_MARKER');

    expect(marker).toEqual(expect.any(String));
    expect(new AiProviderChangedError().message).toContain(marker);
    expect(new AiProviderChangedError().message).not.toContain(
      readWebMarker('AI_PROVIDER_UNAVAILABLE_MARKER')
    );
  });

  it('the server message is the English chat refusal the web shows', () => {
    const chat = JSON.parse(
      readFileSync(
        join(__dirname, '../../../../web/src/lib/i18n/locales/en/chat.json'),
        'utf8'
      )
    ) as { errors: { aiProviderUnavailable: string } };

    expect(new AiProviderUnavailableError().message).toBe(
      chat.errors.aiProviderUnavailable
    );
  });

  it('does not say nothing was sent, which is false once the provider answered', () => {
    expect(new AiProviderUnavailableError().message).not.toContain(
      'Nothing was sent'
    );
  });
});
