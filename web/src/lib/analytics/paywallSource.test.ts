import { describe, expect, it } from 'vitest';
import { PAYWALL_SOURCES, readPaywallSource } from './paywallSource';

const sources = import.meta.glob(
  ['../../**/*.{ts,tsx}', '!../../**/*.test.{ts,tsx}'],
  { query: '?raw', import: 'default', eager: true }
) as Record<string, string>;

const LINK_BUILDER = '../backend/startUnlimitedUpgrade.ts';
const LITERAL_SOURCE = /pricing\/?\?source=([a-z0-9-]+)/g;
const CONSTANT_SOURCE =
  /pricing\/?\?source=\$\{(\w+)\}|startUnlimitedUpgrade\((\w+)\)/g;

function constantValue(file: string, name: string): string | undefined {
  const declaration = new RegExp(String.raw`const ${name} = '([^']+)'`);
  return declaration.exec(file)?.[1];
}

function linkedPaywallSources(): Map<string, string | undefined> {
  const found = new Map<string, string | undefined>();
  for (const [path, file] of Object.entries(sources)) {
    if (path === LINK_BUILDER) continue;
    for (const match of file.matchAll(LITERAL_SOURCE)) {
      found.set(`${path}:${match[1]}`, match[1]);
    }
    for (const match of file.matchAll(CONSTANT_SOURCE)) {
      const name = match[1] ?? match[2];
      found.set(`${path}:${name}`, constantValue(file, name));
    }
  }
  return found;
}

describe('readPaywallSource', () => {
  it.each([...PAYWALL_SOURCES])('keeps the paywall surface %s', (source) => {
    expect(readPaywallSource(source)).toBe(source);
  });

  it.each(['someone@example.com', 'john-smith', 'footer', 'paywall-cancel'])(
    'reports %s as other',
    (source) => {
      expect(readPaywallSource(source)).toBe('other');
    }
  );

  it.each([null, ''])('returns null when the source is %j', (source) => {
    expect(readPaywallSource(source)).toBeNull();
  });

  it('is not fooled by Object.prototype names', () => {
    expect(readPaywallSource('constructor')).toBe('other');
  });
});

describe('paywall links to /pricing', () => {
  const linked = linkedPaywallSources();

  it('finds the pricing links the app builds', () => {
    expect(linked.size).toBeGreaterThanOrEqual(PAYWALL_SOURCES.size);
  });

  it.each([...linked])(
    '%s uses a source on the paywall list',
    (_site, source) => {
      expect(source).toBeDefined();
      expect(PAYWALL_SOURCES.has(source ?? '')).toBe(true);
    }
  );
});
