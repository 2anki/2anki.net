import * as cheerio from 'cheerio';

import { readDocumentTitles, type DocumentTitles } from './documentDeckName';

const MIN_TEXT_CHARS_FOR_CONVERSION = 2;

function removeBoilerplate($: cheerio.CheerioAPI): void {
  $('style, script, head, link[rel="stylesheet"]').remove();
}

function imageOnlyAfterBoilerplate($: cheerio.CheerioAPI): boolean {
  const hasImages = $('img').length > 0;
  if (!hasImages) return false;
  const text = $('body').text().replace(/\s+/g, ' ').trim();
  return text.length < MIN_TEXT_CHARS_FOR_CONVERSION;
}

function strippedAfterBoilerplate($: cheerio.CheerioAPI): string {
  const body = $('body');
  return body.length ? (body.html() ?? '') : $.html();
}

export interface PreparedDocument {
  stripped: string;
  imageOnly: boolean;
  titles: DocumentTitles;
  durationMs: number;
}

// One parse serves the image-only check, the stripped body and the names the
// deck can take. The chunk count the cache key needs means a cache hit now
// pays for this parse; a miss parses once where it used to parse twice.
export function prepareDocument(html: string): PreparedDocument {
  const t0 = Date.now();
  const $ = cheerio.load(html);
  const titles = readDocumentTitles($);
  removeBoilerplate($);
  return {
    imageOnly: imageOnlyAfterBoilerplate($),
    stripped: strippedAfterBoilerplate($),
    titles,
    durationMs: Date.now() - t0,
  };
}
