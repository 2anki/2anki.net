import { describe, expect, it } from 'vitest';

type JsonObject = Record<string, unknown>;

const siblingModules = import.meta.glob<{ default: JsonObject }>(
  '../*/*.json',
  { eager: true }
);
const chineseModules = import.meta.glob<{ default: JsonObject }>('./*.json', {
  eager: true,
});

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

function collectKeys(value: unknown, prefix: string, out: Set<string>): void {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    out.add(prefix.replace(PLURAL_SUFFIX, ''));
    return;
  }
  for (const [key, child] of Object.entries(value as JsonObject)) {
    const path = prefix ? `${prefix}.${key}` : key;
    collectKeys(child, path, out);
  }
}

function collectValues(
  value: unknown,
  prefix: string,
  out: Map<string, string>
): void {
  if (typeof value === 'string') {
    out.set(prefix, value);
    return;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return;
  }
  for (const [key, child] of Object.entries(value as JsonObject)) {
    const path = prefix ? `${prefix}.${key}` : key;
    collectValues(child, path, out);
  }
}

function loadNamespace(language: string, namespace: string): JsonObject {
  if (language === 'zh') {
    const mod = chineseModules[`./${namespace}.json`];
    if (!mod) {
      throw new Error(`Missing locale module zh/${namespace}.json`);
    }
    return mod.default;
  }
  const suffix = `/${language}/${namespace}.json`;
  const entry = Object.entries(siblingModules).find(([path]) =>
    path.endsWith(suffix)
  );
  if (!entry) {
    throw new Error(`Missing locale module ${suffix}`);
  }
  return entry[1].default;
}

const namespaces = [
  'account',
  'ankify',
  'chat',
  'common',
  'errors',
  'landing',
  'marketing',
  'search',
  'tools',
];

describe('Chinese locale parity', () => {
  it.each(namespaces)(
    'zh/%s.json has the same logical keys as en',
    (namespace) => {
      const enKeys = new Set<string>();
      const zhKeys = new Set<string>();
      collectKeys(loadNamespace('en', namespace), '', enKeys);
      collectKeys(loadNamespace('zh', namespace), '', zhKeys);

      const missingInZh = Array.from(enKeys).filter((key) => !zhKeys.has(key));
      const extraInZh = Array.from(zhKeys).filter((key) => !enKeys.has(key));

      expect(missingInZh).toEqual([]);
      expect(extraInZh).toEqual([]);
    }
  );

  it.each(namespaces)(
    'zh/%s.json translates its values away from English',
    (namespace) => {
      const enValues = new Map<string, string>();
      const zhValues = new Map<string, string>();
      collectValues(loadNamespace('en', namespace), '', enValues);
      collectValues(loadNamespace('zh', namespace), '', zhValues);

      const comparable = Array.from(zhValues.entries()).filter(([key]) => {
        const enValue = enValues.get(key);
        if (enValue == null) {
          return false;
        }
        return /[A-Za-z]{4,}/.test(enValue) && !enValue.includes('{{');
      });

      const translated = comparable.filter(
        ([key, zhValue]) => zhValue !== enValues.get(key)
      );

      expect(comparable.length).toBeGreaterThan(10);
      expect(translated.length).toBeGreaterThan(comparable.length * 0.8);
    }
  );
});
