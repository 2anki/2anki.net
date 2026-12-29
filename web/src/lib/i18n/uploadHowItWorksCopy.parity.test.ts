import { describe, expect, it } from 'vitest';

const common = import.meta.glob('./locales/*/common.json', {
  eager: true,
}) as Record<string, { default: Record<string, unknown> }>;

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

const STEP_KEYS = [
  'step1Title',
  'step1Body',
  'step2Title',
  'step2Body',
  'step3Title',
  'step3Body',
];

function uploadPage(lang: string): Record<string, unknown> {
  const upload = common[`./locales/${lang}/common.json`].default
    .upload as Record<string, unknown>;
  return upload.page as Record<string, unknown>;
}

describe('upload page How it works copy', () => {
  it('keeps the English step 1 body to the two card rules', () => {
    expect(uploadPage('en').step1Body).toBe(
      'Each Notion toggle becomes a card. In a Word file, each heading becomes a card front.'
    );
  });

  it.each(LANGS)('%s defines every step title and body', (lang) => {
    const page = uploadPage(lang);
    for (const key of STEP_KEYS) {
      expect(typeof page[key]).toBe('string');
      expect((page[key] as string).length).toBeGreaterThan(0);
    }
  });

  it.each(LANGS)(
    '%s step 1 names Notion and Word and no longer lists the formats',
    (lang) => {
      const body = uploadPage(lang).step1Body as string;
      expect(body).toContain('Notion');
      expect(body).toContain('Word');
      expect(body).not.toContain('PowerPoint');
      expect(body).not.toContain('CSV');
    }
  );

  it.each(['es', 'it', 'nl', 'pt'])(
    '%s step 1 calls a Notion toggle what the rest of its upload strings call it',
    (lang) => {
      const upload = common[`./locales/${lang}/common.json`].default
        .upload as Record<string, Record<string, string>>;
      expect(upload.form.readingNextToggles).toMatch(/\btoggle\b/);
      expect(uploadPage(lang).step1Body).toMatch(/\btoggle\b/);
    }
  );

  it.each(LANGS)('%s step copy carries no dash or ellipsis', (lang) => {
    const page = uploadPage(lang);
    for (const key of STEP_KEYS) {
      expect(page[key]).not.toMatch(/[–—…]| - |\.\.\./);
    }
  });

  it.each(LANGS)('%s keeps the link row strings', (lang) => {
    const page = uploadPage(lang);
    expect(typeof page.comingFromNotion).toBe('string');
    expect(typeof page.howToExport).toBe('string');
  });
});
