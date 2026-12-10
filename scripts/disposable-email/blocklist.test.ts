import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  BLOCKLIST_COMMIT,
  BLOCKLIST_LICENCE,
  BLOCKLIST_SHA256,
  BlocklistChecksumError,
  BlocklistFormatError,
  blocklistUrl,
  buildVendoredBlocklist,
  byCodeUnit,
  parseBlocklist,
} from './blocklist';

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

describe('parseBlocklist', () => {
  it('returns the domains lowercased, sorted and without duplicates', () => {
    expect(
      parseBlocklist('yopmail.com\n10MinuteMail.com\n\nyopmail.com\n')
    ).toEqual(['10minutemail.com', 'yopmail.com']);
  });

  it('skips comment lines', () => {
    expect(parseBlocklist('# header\nyopmail.com')).toEqual(['yopmail.com']);
  });

  it('refuses a line that is not a domain', () => {
    expect(() => parseBlocklist('yopmail.com\n<script>')).toThrow(
      BlocklistFormatError
    );
  });
});

describe('buildVendoredBlocklist', () => {
  it('records where the list came from next to the domains', () => {
    const text = 'yopmail.com\n';

    expect(buildVendoredBlocklist(text, sha256(text), 'abc123')).toEqual({
      source: blocklistUrl('abc123'),
      licence: BLOCKLIST_LICENCE,
      commit: 'abc123',
      sha256: sha256(text),
      domains: ['yopmail.com'],
    });
  });

  it('refuses a download whose checksum does not match the pinned one', () => {
    expect(() =>
      buildVendoredBlocklist('yopmail.com\n', 'f'.repeat(64), 'abc123')
    ).toThrow(BlocklistChecksumError);
  });
});

describe('the vendored file', () => {
  const vendored = JSON.parse(
    readFileSync(
      path.join(
        __dirname,
        '../../src/lib/User/disposableEmail/disposableEmailDomains.json'
      ),
      'utf-8'
    )
  ) as {
    source: string;
    licence: string;
    commit: string;
    sha256: string;
    domains: string[];
  };

  it('matches the pinned commit and checksum', () => {
    expect(vendored).toMatchObject({
      source: blocklistUrl(BLOCKLIST_COMMIT),
      licence: BLOCKLIST_LICENCE,
      commit: BLOCKLIST_COMMIT,
      sha256: BLOCKLIST_SHA256,
    });
  });

  it('holds a sorted list with no duplicates', () => {
    expect(vendored.domains).toEqual(
      [...new Set(vendored.domains)].sort(byCodeUnit)
    );
  });
});
