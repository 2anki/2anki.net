import type { CustomDetector } from 'i18next-browser-languagedetector';

export const BROWSER_LANGUAGES_DETECTOR =
  'browserLanguagesWithoutTraditionalChinese';

const TRADITIONAL_CHINESE_REGIONS: ReadonlySet<string> = new Set([
  'tw',
  'hk',
  'mo',
]);

export function isTraditionalChinese(code: string): boolean {
  const [language, ...subtags] = code.toLowerCase().split(/[-_]/);
  if (language !== 'zh') return false;
  if (subtags.includes('hant')) return true;
  if (subtags.includes('hans')) return false;
  return subtags.some((subtag) => TRADITIONAL_CHINESE_REGIONS.has(subtag));
}

function isBareChinese(code: string): boolean {
  return code.toLowerCase() === 'zh';
}

function navigatorLanguages(): string[] {
  const browser = globalThis.navigator;
  if (browser == null) return [];
  if (browser.languages != null && browser.languages.length > 0) {
    return [...browser.languages];
  }
  return browser.language ? [browser.language] : [];
}

export const browserLanguagesDetector: CustomDetector = {
  name: BROWSER_LANGUAGES_DETECTOR,
  lookup() {
    const browserLanguages = navigatorLanguages();
    const firstTraditional = browserLanguages.findIndex(isTraditionalChinese);
    const languages = browserLanguages.filter(
      (language, index) =>
        !isTraditionalChinese(language) &&
        !(
          isBareChinese(language) &&
          firstTraditional !== -1 &&
          firstTraditional < index
        )
    );
    return languages.length > 0 ? languages : undefined;
  },
};
