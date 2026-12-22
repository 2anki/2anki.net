import { describe, expect, it } from 'vitest';

import { CONVERT_LANDING_PAGES } from './convertLandingConfig';

function strings(node: unknown, path: string): [string, string][] {
  if (typeof node === 'string') return [[path, node]];
  if (Array.isArray(node)) {
    return node.flatMap((child, i) => strings(child, `${path}[${i}]`));
  }
  if (node != null && typeof node === 'object') {
    return Object.entries(node).flatMap(([key, child]) =>
      strings(child, `${path}.${key}`)
    );
  }
  return [];
}

describe('English convert landing copy', () => {
  const all = strings([...CONVERT_LANDING_PAGES.values()], 'pages');

  it('has strings to check', () => {
    expect(all.length).toBeGreaterThan(500);
  });

  it('uses no em-dash as a clause joiner', () => {
    const offenders = all
      .filter(([, text]) => text.includes(' — ') || text.startsWith('— '))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });
});
