const LAZY_LOCALE_FILE =
  /[\\/]lib[\\/]i18n[\\/]locales[\\/]([a-z]{2})[\\/][^\\/]+\.json$/;

export function localeChunkName(id: string): string | undefined {
  const language = LAZY_LOCALE_FILE.exec(id)?.[1];
  if (language == null || language === 'en') {
    return undefined;
  }
  return `locale-${language}`;
}
