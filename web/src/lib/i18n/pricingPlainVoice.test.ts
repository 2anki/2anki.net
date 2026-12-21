import { describe, expect, it } from 'vitest';

import common from './locales/en/common.json';

type Tree = Record<string, unknown>;

function leaves(node: unknown, path: string): [string, string][] {
  if (typeof node === 'string') return [[path, node]];
  if (node != null && typeof node === 'object') {
    return Object.entries(node as Tree).flatMap(([key, child]) =>
      leaves(child, `${path}.${key}`)
    );
  }
  return [];
}

describe('English pricing copy', () => {
  const strings = leaves((common as Tree).pricing, 'pricing');

  it('has pricing strings to check', () => {
    expect(strings.length).toBeGreaterThan(50);
  });

  it('uses no em-dash as a clause joiner', () => {
    const offenders = strings
      .filter(([key]) => key !== 'pricing.socialProof')
      .filter(([, text]) => text.includes(' — ') || text.startsWith('— '))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });
});
