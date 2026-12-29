import { describe, expect, it } from 'vitest';

import ankiToNotionCopy from '../../pages/LandingPage/copy/ankiToNotion';
import mcatCopy from '../../pages/LandingPage/copy/mcat';
import nclexCopy from '../../pages/LandingPage/copy/nclex';
import step1Copy from '../../pages/LandingPage/copy/step1';
import usmleCopy from '../../pages/LandingPage/copy/usmle';

type Tree = Record<string, unknown>;

const LANGS = [
  'en',
  'de',
  'es',
  'fr',
  'it',
  'ja',
  'nl',
  'pl',
  'pt',
  'ru',
  'zh',
];

const files = import.meta.glob(
  './locales/*/{common,marketing,landing,homepage}.json',
  {
    eager: true,
  }
) as Record<string, { default: Tree }>;

function namespace(lang: string, ns: string): Tree {
  return files[`./locales/${lang}/${ns}.json`].default;
}

function lookup(tree: Tree, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, key) =>
        node != null && typeof node === 'object'
          ? (node as Tree)[key]
          : undefined,
      tree
    );
}

function leaves(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (node != null && typeof node === 'object') {
    return Object.values(node as Tree).flatMap(leaves);
  }
  return [];
}

function value(lang: string, key: string): unknown {
  const [ns, path] = key.split(':');
  return lookup(namespace(lang, ns), path);
}

const REWRITTEN_KEYS = [
  'common:downloads.subtitle',
  'common:downloads.emailVerified',
  'marketing:about.subtitle',
  'marketing:about.heroBody',
  'marketing:about.philosophyPrefix',
  'marketing:contact.subtitle',
  'marketing:nativeApp.feature3Title',
  'marketing:nativeApp.step3Body',
  'marketing:nativeApp.faq3A',
  'marketing:nativeApp.finalTitle',
  'landing:pages.anki-to-notion.h1',
  'landing:pages.mcat-anki.subhead',
  'landing:pages.nclex-anki.subhead',
  'landing:pages.step1-anki.subhead',
  'landing:pages.usmle-anki.subhead',
];

const CARD_QUALITY_SLOGAN = /atomic|no empty backs/i;

describe('plain copy that replaced the repeated slogan', () => {
  it.each(LANGS)('%s fills every rewritten key', (lang) => {
    for (const key of REWRITTEN_KEYS) {
      const translated = value(lang, key);
      expect(typeof translated).toBe('string');
      expect((translated as string).trim().length).toBeGreaterThan(0);
    }
  });

  it.each(LANGS)(
    '%s no longer has the home badge that repeated the hero subtitle',
    (lang) => {
      expect(value(lang, 'common:home.hero.aiBadgeIntro')).toBeUndefined();
    }
  );

  it('mentions the card-quality slogan in exactly one English home string, the hero subtitle', () => {
    const home = [
      ...leaves(lookup(namespace('en', 'common'), 'home')),
      ...leaves(namespace('en', 'homepage')),
    ];
    const mentions = home.filter((text) => CARD_QUALITY_SLOGAN.test(text));
    expect(mentions).toEqual([value('en', 'common:home.hero.subtitle')]);
  });

  it('keeps the card-quality slogan off the My decks subtitle', () => {
    expect(value('en', 'common:downloads.subtitle')).not.toMatch(
      CARD_QUALITY_SLOGAN
    );
  });

  it.each(REWRITTEN_KEYS)('en %s writes card counts as numerals', (key) => {
    expect(value('en', key)).not.toMatch(/\bone card\b/i);
  });

  it.each(LANGS)(
    '%s keeps the About philosophy prefix open for the SuperMemo link',
    (lang) => {
      const prefix = value(lang, 'marketing:about.philosophyPrefix') as string;
      expect(prefix).not.toMatch(/[.。]\s*$/);
    }
  );

  it.each([
    [ankiToNotionCopy.h1, 'landing:pages.anki-to-notion.h1'],
    [mcatCopy.subhead, 'landing:pages.mcat-anki.subhead'],
    [nclexCopy.subhead, 'landing:pages.nclex-anki.subhead'],
    [step1Copy.subhead, 'landing:pages.step1-anki.subhead'],
    [usmleCopy.subhead, 'landing:pages.usmle-anki.subhead'],
  ])(
    'prerendered copy %s matches the English locale string',
    (copyText, key) => {
      expect(copyText).toBe(value('en', key));
    }
  );
});
