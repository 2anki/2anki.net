import { describe, expect, it } from 'vitest';

const modules = import.meta.glob('./locales/*/*.json', {
  eager: true,
}) as Record<string, { default: Record<string, unknown> }>;

function collectStrings(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (node !== null && typeof node === 'object') {
    return Object.values(node).flatMap(collectStrings);
  }
  return [];
}

function stringsOf(language: string, namespace: string): string[] {
  const loaded = modules[`./locales/${language}/${namespace}.json`];
  expect(loaded).toBeDefined();
  return collectStrings(loaded.default);
}

const MISLEADING_PHRASES: [
  language: string,
  namespace: string,
  phrase: string,
  reading: string,
][] = [
  [
    'it',
    'landing',
    'Ogni elenco puntato di primo livello',
    'a whole bulleted list, not one bullet, becomes a card front',
  ],
  [
    'nl',
    'landing',
    'gratis abonnement',
    'the free plan is called a subscription next to the paid subscription',
  ],
  [
    'it',
    'downloadsx',
    'in un elenco puntato',
    'each question goes in a whole bulleted list, not one bullet',
  ],
  [
    'ru',
    'landing',
    'Изображения переносятся в .zip',
    'images are moved into a .zip',
  ],
  ['fr', 'landing', 'Les images passent dans un .zip', 'images go into a .zip'],
  [
    'pl',
    'landing',
    'Obrazy przechodzą w pliku .zip',
    'images pass inside a .zip',
  ],
  ['de', 'chat', 'Aktionen für die Unterhaltung', 'actions for entertainment'],
  [
    'de',
    'landing',
    '* oder - Zeichen',
    'an unhyphenated compound split across two symbols',
  ],
  [
    'nl',
    'landing',
    '* of - tekens',
    'an unhyphenated compound split across two symbols',
  ],
];

const CORRECTED_PHRASES: [
  language: string,
  namespace: string,
  phrase: string,
  expectedCount: number,
][] = [
  ['it', 'landing', 'Ogni punto elenco di primo livello', 3],
  ['it', 'downloadsx', 'in un punto elenco', 2],
  ['nl', 'landing', 'gratis plan', 5],
  ['ru', 'landing', 'Изображения переносятся через .zip', 3],
  ['fr', 'landing', 'Les images passent via un .zip', 3],
  ['pl', 'landing', 'Obrazy przenosisz w pliku .zip', 3],
  ['de', 'chat', 'Aktionen für diese Unterhaltung', 1],
  ['de', 'landing', 'Zeichen wie * oder -', 4],
  ['nl', 'landing', 'tekens zoals * of -', 4],
];

const FREE_TIER_PLAN_WORDING: [
  namespace: string,
  key: string,
  phrases: string[],
][] = [
  ['ankify', 'plan.subtitle', ['Je plan']],
  ['cardoptions', 'options.ai-comprehensive.description', ['betaalde plannen']],
  ['chat', 'paywall.heading', ['betaald plan']],
  ['chat', 'paywall.seePlans', ['Bekijk plannen']],
  ['common', 'upload.limit.seePlans', ['Bekijk plannen']],
  ['common', 'upload.form.aiRescueUpgrade', ['betaald plan']],
  ['common', 'pricing.kicker', ['Plannen']],
  ['common', 'pricing.philosophy', ['Betaalde plannen']],
  ['common', 'pricing.features.subheading', ['Elk plan', 'Betaalde plannen']],
  ['downloadsx', 'truncation.subDeckSkipped', ['betaalde plannen']],
  ['downloadsx', 'thinDeck.fewCardsPaidAi_one', ['betaald plan']],
  ['downloadsx', 'thinDeck.fewCardsPaidAi_other', ['betaald plan']],
  ['errors', 'messages.monthlyLimit.detail', ['Upgrade je plan']],
  ['errors', 'messages.monthlyLimit.plan', ['Met een plan']],
  ['errors', 'upload.pdf_page_limit.title', ['zonder plan']],
  ['errors', 'upload.pdf_page_limit.detail', ['kies een plan']],
  ['homepage', 'formats.uploadLimits', ['betaald plan']],
  ['homepage', 'plans.seePlans', ['Plannen vergelijken']],
  [
    'landing',
    'pages.ai-flashcard-generator.relatedLinks.3',
    ['Plannen en AI-credits bekijken'],
  ],
  [
    'landing',
    'pages.convert-google-docs-to-anki.faqs.4.a',
    ['het betaalde plan'],
  ],
  ['landing', 'pages.convert-pdf-to-anki.faqs.1.a', ['betaald plan']],
  ['landing', 'pages.convert-pdf-to-anki.faqs.3.a', ['betaalde plannen']],
  ['landing', 'pages.convert-photo-to-anki.faqs.3.a', ['Betaalde plannen']],
  ['landing', 'pages.convert-evernote-to-anki.faqs.3.a', ['betaald plan']],
  ['marketing', 'notionLanding.plans', ['Plannen']],
  ['marketing', 'notionLanding.metaDescription', ['maandplan']],
  ['pricingtable', 'heading', ['plannen']],
  ['pricingtable', 'faq.q3.question', ['Pro-plan']],
  ['pricingtable', 'faq.q4.question', ['Lifetime-plan']],
  ['pricingtable', 'faq.q8.answer', ['land en plan']],
  ['pricingtable', 'faq.q6.answer', ['Dezelfde plannen']],
  ['search', 'limit.seePlans', ['Bekijk plannen']],
  ['tools', 'print.viewPlans', ['Bekijk plannen']],
  ['tools', 'print.previewFreePdfUsed', ['een plan']],
  ['tools', 'print.previewFreePdfOverLimit', ['een plan']],
  ['tools', 'print.seeAllPlans', ['Alle plannen bekijken']],
  ['tools', 'import.viewPlans', ['Bekijk plannen']],
  ['tools', 'photo.quotaReached', ['Betaalde plannen']],
  ['tools', 'photo.attemptsLimited', ['Betaalde plannen']],
  ['tools', 'occlusion.seePlans', ['Bekijk plannen']],
  ['tools', 'templates.aiPaywallBody', ['betaald plan']],
  ['tools', 'templates.aiPaywallSeePlans', ['Bekijk plannen']],
  ['tools', 'mindmaps.monthlyLimit_one', ['Je plan']],
  ['tools', 'mindmaps.monthlyLimit_other', ['Je plan']],
  ['tools', 'mindmaps.limitSubheading_one', ['Je plan']],
  ['tools', 'mindmaps.limitSubheading_other', ['Je plan']],
  ['tools', 'apkgCsv.helper', ['Betaalde plannen']],
  ['tools', 'apkgCsv.capPlan', ['Je plan']],
  ['account', 'planDetails.seePlans', ['Bekijk plannen']],
  ['accountx', 'limit.disposableEmail_one', ['bekijk de plannen']],
  ['accountx', 'limit.disposableEmail_other', ['bekijk de plannen']],
  ['accountx', 'limit.disposableEmailPhoto', ['bekijk de plannen']],
  ['accountx', 'limit.disposableEmailPhotoHint', ['bekijk de plannen']],
  ['accountx', 'limit.disposableEmailUploadHint', ['bekijk de plannen']],
];

function valueAt(node: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((current, part) => {
    if (current !== null && typeof current === 'object') {
      return (current as Record<string, unknown>)[part];
    }
    return undefined;
  }, node);
}

describe('translation review pass', () => {
  it.each(MISLEADING_PHRASES)(
    '%s %s no longer says "%s" (%s)',
    (language, namespace, phrase) => {
      const matches = stringsOf(language, namespace).filter((value) =>
        value.includes(phrase)
      );
      expect(matches).toEqual([]);
    }
  );

  it.each(CORRECTED_PHRASES)(
    '%s %s says "%s" %i times',
    (language, namespace, phrase, expectedCount) => {
      const matches = stringsOf(language, namespace).filter((value) =>
        value.includes(phrase)
      );
      expect(matches).toHaveLength(expectedCount);
    }
  );

  it('no nl locale file calls the free plan a subscription', () => {
    const offenders = Object.entries(modules)
      .filter(([path]) => path.startsWith('./locales/nl/'))
      .flatMap(([path, loaded]) =>
        collectStrings(loaded.default)
          .filter((value) => /gratis[- ]?abonnement/i.test(value))
          .map((value) => `${path}: ${value}`)
      );
    expect(offenders).toEqual([]);
  });

  it('nl plan card labels the free plan as a plan', () => {
    const chrome = stringsOf('nl', 'chrome');
    expect(chrome).toContain('Je plan');
    expect(chrome).not.toContain('Je abonnement');
  });

  it.each(FREE_TIER_PLAN_WORDING)(
    'nl %s %s says plan, not subscription, to free readers',
    (namespace, key, phrases) => {
      const value = valueAt(
        modules[`./locales/nl/${namespace}.json`].default,
        key
      );
      expect(typeof value).toBe('string');
      for (const phrase of phrases) {
        expect(value).toContain(phrase);
      }
      expect(value).not.toMatch(/abonnement/i);
    }
  );
});
