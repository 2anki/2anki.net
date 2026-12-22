export const APKG_CSV_PATHNAME = '/convert/apkg-to-csv';

export const IMAGE_PATHNAMES: ReadonlySet<string> = new Set([
  '/convert/photo-to-anki',
  '/convert/screenshot-to-anki',
]);

export const TOOL_HERO_PATHNAMES: ReadonlySet<string> = new Set([
  APKG_CSV_PATHNAME,
  ...IMAGE_PATHNAMES,
]);
