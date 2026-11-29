import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AI_CREDITS_BUSY_WARNING_CODE,
  AI_CREDITS_PARTIAL_SLOW_WARNING_CODE,
  AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE,
  AI_CREDITS_PARTIAL_WARNING_CODE,
  AI_CREDITS_WARNING_CODE,
  AI_GIFT_BUSY_WARNING_CODE,
  ZIP_PARTLY_RECOVERED_WARNING_CODE,
} from './uploadResponse';

function readServerAiCreditsWarningCode(): string {
  const source = readFileSync(
    join(
      __dirname,
      '../../../../../../',
      'src/lib/claude/aiCredits/uploadWarning.ts'
    ),
    'utf8'
  );
  const match = /AI_CREDITS_EXHAUSTED_WARNING_CODE = '([a-z-]+)'/.exec(source);
  if (match == null) {
    throw new Error(
      'AI_CREDITS_EXHAUSTED_WARNING_CODE not found in server source'
    );
  }
  return match[1];
}

function readServerZipWarningCode(): string | undefined {
  const source = readFileSync(
    join(__dirname, '../../../../../../', 'src/lib/zip/damagedZipMessage.ts'),
    'utf8'
  );
  return /ZIP_PARTLY_RECOVERED_WARNING = '([a-z-]+)'/.exec(source)?.[1];
}

describe('partly recovered zip warning code parity', () => {
  it('the web code equals the server value', () => {
    expect(ZIP_PARTLY_RECOVERED_WARNING_CODE).toBe(readServerZipWarningCode());
  });
});

describe('AI credits warning code parity', () => {
  it('the web warning code the X-Warning-Code header is matched against equals the server value', () => {
    expect(AI_CREDITS_WARNING_CODE).toBe(readServerAiCreditsWarningCode());
  });
});

describe('bought credits warning code parity', () => {
  const source = () =>
    readFileSync(
      join(
        __dirname,
        '../../../../../../',
        'src/lib/claude/aiCredits/uploadWarning.ts'
      ),
      'utf8'
    );

  it('the busy code equals the server value', () => {
    expect(AI_CREDITS_BUSY_WARNING_CODE).toBe(
      /AI_CREDITS_BUSY_WARNING_CODE = '([a-z-]+)'/.exec(source())?.[1]
    );
  });

  it('the stopped-partway code equals the server value', () => {
    expect(AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE).toBe(
      /AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE =\s*'([a-z-]+)'/.exec(
        source()
      )?.[1]
    );
  });

  it('the took-too-long code equals the server value', () => {
    expect(AI_CREDITS_PARTIAL_SLOW_WARNING_CODE).toBe(
      /AI_CREDITS_PARTIAL_SLOW_WARNING_CODE = '([a-z-]+)'/.exec(source())?.[1]
    );
  });

  it('the partial code equals the server value', () => {
    expect(AI_CREDITS_PARTIAL_WARNING_CODE).toBe(
      /AI_CREDITS_PARTIAL_WARNING_CODE = '([a-z-]+)'/.exec(source())?.[1]
    );
  });
});

describe('gift busy warning code parity', () => {
  it('the web code equals the server value', () => {
    const source = readFileSync(
      join(
        __dirname,
        '../../../../../../',
        'src/lib/claude/aiCredits/uploadWarning.ts'
      ),
      'utf8'
    );
    expect(AI_GIFT_BUSY_WARNING_CODE).toBe(
      /AI_GIFT_BUSY_WARNING_CODE = '([a-z-]+)'/.exec(source)?.[1]
    );
  });
});
