import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PDF_FREE_MAX_PAGES } from './convertPDFToImages';

const webSrc = join(__dirname, '../../../../web/src');
const localesDir = join(webSrc, 'lib/i18n/locales');
const locales = readdirSync(localesDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

function pageLimitCopy(locale: string): { title: string; detail: string } {
  const errors = JSON.parse(
    readFileSync(join(localesDir, locale, 'errors.json'), 'utf8')
  );
  return errors.upload.pdf_page_limit;
}

function supportedWebLanguages(): string[] {
  const source = readFileSync(
    join(webSrc, 'lib/i18n/supportedLanguages.ts'),
    'utf8'
  );
  const list = /SUPPORTED_LANGUAGES = \[([^\]]+)\]/.exec(source)?.[1] ?? '';
  return Array.from(list.matchAll(/'([a-z]{2})'/g), (match) => match[1]);
}

function webDefaultCopy(): string | undefined {
  const source = readFileSync(
    join(webSrc, 'components/errors/helpers/getErrorMessage.ts'),
    'utf8'
  );
  return /pdf_page_limit: \{([^}]+)\}/.exec(source)?.[1];
}

describe('the page limit My decks states matches the limit the server enforces', () => {
  it('ships in every language the web app offers', () => {
    expect(supportedWebLanguages().length).toBeGreaterThan(1);
    expect([...locales].sort()).toEqual(supportedWebLanguages().sort());
  });

  it.each(locales)('%s', (locale) => {
    const { title, detail } = pageLimitCopy(locale);
    expect(title).toContain(String(PDF_FREE_MAX_PAGES));
    expect(detail).toContain(String(PDF_FREE_MAX_PAGES));
  });

  it('the built-in fallback copy', () => {
    const copy = webDefaultCopy();
    expect(copy).toEqual(expect.any(String));
    expect(copy?.split(String(PDF_FREE_MAX_PAGES))).toHaveLength(3);
  });
});
