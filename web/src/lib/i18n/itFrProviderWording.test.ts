import { describe, expect, it } from 'vitest';

const namespaces = import.meta.glob('./locales/{it,fr}/*.json', {
  eager: true,
}) as Record<string, { default: unknown }>;

function collectStrings(node: unknown, found: string[]): string[] {
  if (typeof node === 'string') {
    found.push(node);
  } else if (node !== null && typeof node === 'object') {
    for (const child of Object.values(node)) {
      collectStrings(child, found);
    }
  }
  return found;
}

const BEFORE_PLACEHOLDER =
  /\b(la|le|l['’]|di|de|d['’]|del|du)\s*\{\{provider\}\}/i;

describe('it and fr copy keeps articles away from the provider name', () => {
  const providerLines = Object.entries(namespaces)
    .filter(([path]) => !path.endsWith('/account.json'))
    .flatMap(([path, module]) =>
      collectStrings(module.default, [])
        .filter((line) => line.includes('{{provider}}'))
        .map((line): [string, string] => [path, line])
    );

  it('finds provider lines to check', () => {
    expect(providerLines.length).toBeGreaterThan(0);
  });

  it.each(providerLines)('%s: %s', (_path, line) => {
    expect(line).not.toMatch(BEFORE_PLACEHOLDER);
  });
});
