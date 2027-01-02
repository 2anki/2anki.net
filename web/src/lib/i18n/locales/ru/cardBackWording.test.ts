import { describe, expect, it } from 'vitest';

const namespaces = import.meta.glob<{ default: unknown }>('./*.json', {
  eager: true,
});

function collectStrings(value: unknown, path: string, out: [string, string][]) {
  if (typeof value === 'string') {
    out.push([path, value]);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      collectStrings(child, path ? `${path}.${key}` : key, out);
    }
  }
}

describe('ru card back wording', () => {
  it('loads the ru namespaces', () => {
    expect(Object.keys(namespaces)).toContain('./landing.json');
  });

  it('says обратная сторона, never оборотная, for the back of a card', () => {
    const offenders: string[] = [];
    for (const [file, mod] of Object.entries(namespaces)) {
      const strings: [string, string][] = [];
      collectStrings(mod.default, '', strings);
      for (const [key, text] of strings) {
        if (/оборотн/i.test(text)) offenders.push(`${file} ${key}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
