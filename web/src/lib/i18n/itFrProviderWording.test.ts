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
  /(?:(?:^|[^\p{L}])(?:la|le|di|de|del|della|du|des|al|dal|au|aux)\s+|(?:l|d|all|dell|dall)['’]\s*|\bAPI\s+)\{\{provider\}\}/iu;

describe('the article guard', () => {
  it.each([
    "all'API di {{provider}}",
    'L’API di {{provider}}',
    'à l’API {{provider}}',
    'dell’{{provider}}',
    'au {{provider}}',
  ])('flags the old wording: %s', (line) => {
    expect(line).toMatch(BEFORE_PLACEHOLDER);
  });

  it.each([
    'Le chat envoie tes messages à {{provider}}',
    '{{provider}} riceve i tuoi messaggi della chat',
    "all'API del fornitore di IA ({{provider}})",
  ])('accepts the new wording: %s', (line) => {
    expect(line).not.toMatch(BEFORE_PLACEHOLDER);
  });
});

describe('it and fr copy keeps articles away from the provider name', () => {
  const providerLines = Object.entries(namespaces)
    // account.json belongs to the in-flight account page work, so this guard leaves it out for now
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
