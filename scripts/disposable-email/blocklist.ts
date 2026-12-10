import { createHash } from 'node:crypto';

export const BLOCKLIST_REPOSITORY =
  'https://github.com/disposable-email-domains/disposable-email-domains';
export const BLOCKLIST_COMMIT = 'b1f44bca6fa9770956651a68d6f55b8f05d1c45a';
export const BLOCKLIST_SHA256 =
  '24c56d590a66d26d31210c65c1ba91a0fcde04834a0e3c067fe2d8aac869a5df';
export const BLOCKLIST_LICENCE = 'CC0-1.0';

const BLOCKLIST_FILE = 'disposable_email_blocklist.conf';
const DOMAIN_LINE =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export interface VendoredBlocklist {
  source: string;
  licence: string;
  commit: string;
  sha256: string;
  domains: string[];
}

export class BlocklistChecksumError extends Error {
  constructor(expected: string, actual: string) {
    super(`Blocklist checksum ${actual} does not match the pinned ${expected}`);
    this.name = 'BlocklistChecksumError';
  }
}

export class BlocklistFormatError extends Error {
  constructor(line: string) {
    super(
      `Blocklist line is not a domain: ${JSON.stringify(line.slice(0, 80))}`
    );
    this.name = 'BlocklistFormatError';
  }
}

export function blocklistUrl(commit: string): string {
  return `https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/${commit}/${BLOCKLIST_FILE}`;
}

export function byCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function parseBlocklist(text: string): string[] {
  const domains = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw.trim().toLowerCase();
    if (line === '' || line.startsWith('#')) continue;
    if (!DOMAIN_LINE.test(line)) {
      throw new BlocklistFormatError(line);
    }
    domains.add(line);
  }
  return [...domains].sort(byCodeUnit);
}

export function buildVendoredBlocklist(
  text: string,
  expectedSha256: string,
  commit: string
): VendoredBlocklist {
  const actual = createHash('sha256').update(text).digest('hex');
  if (actual !== expectedSha256) {
    throw new BlocklistChecksumError(expectedSha256, actual);
  }
  return {
    source: blocklistUrl(commit),
    licence: BLOCKLIST_LICENCE,
    commit,
    sha256: actual,
    domains: parseBlocklist(text),
  };
}
