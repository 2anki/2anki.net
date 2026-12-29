import { describe, expect, it } from 'vitest';

import { CONVERT_LANDING_PAGES } from './convertLandingConfig';

type Tree = { [key: string]: string | Tree };

const EXPORT_WORD: Record<string, string> = {
  en: 'export',
  de: 'Export',
  es: 'exportación',
  fr: 'export',
  it: 'export',
  ja: 'エクスポート',
  nl: 'export',
  pl: 'eksport',
  pt: 'exportação',
  ru: 'экспорт',
  zh: '导出',
};

const landingResources = import.meta.glob<Tree>(
  '../../lib/i18n/locales/*/landing.json',
  { eager: true, import: 'default' }
);

function tablesSubhead(locale: string): unknown {
  const landing =
    landingResources[`../../lib/i18n/locales/${locale}/landing.json`];
  const pages = landing.pages as Tree;
  const page = pages['convert-notion-tables-to-anki'] as Tree;
  return page.subhead;
}

describe('Notion tables hero names the upload path it sits above', () => {
  it('says to drop the export in the English config', () => {
    expect(
      CONVERT_LANDING_PAGES.get('notion-tables-to-anki')?.subhead
    ).toContain('export');
  });

  it.each(Object.entries(EXPORT_WORD))(
    'says to drop the export in %s',
    (locale, exportWord) => {
      expect(tablesSubhead(locale)).toEqual(
        expect.stringContaining(exportWord)
      );
    }
  );
});
