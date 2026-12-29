export const SUPPORTED_LANGUAGES = [
  'en',
  'de',
  'es',
  'ja',
  'fr',
  'pt',
  'ru',
  'it',
  'nl',
  'pl',
  'zh',
  'ar',
] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

// Native language names (endonyms) shown in the picker. Endonyms are the same
// regardless of the viewer's language, so they need no translation keys.
export const LANGUAGE_ENDONYMS: Record<SupportedLanguage, string> = {
  en: 'English',
  de: 'Deutsch',
  es: 'Español',
  ja: '日本語',
  fr: 'Français',
  pt: 'Português',
  ru: 'Русский',
  it: 'Italiano',
  nl: 'Nederlands',
  pl: 'Polski',
  zh: '简体中文',
  ar: 'العربية',
};

export const NON_ENGLISH_LANGUAGES: readonly SupportedLanguage[] =
  SUPPORTED_LANGUAGES.filter((language) => language !== 'en');
