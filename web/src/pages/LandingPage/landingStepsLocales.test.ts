import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SUPPORTED_LANGUAGES } from '../../lib/i18n/supportedLanguages';

type StepEntry = { title?: unknown; body?: unknown };
type LandingResource = {
  pages?: Record<string, { steps?: Record<string, StepEntry> }>;
};

const localesDir = join(__dirname, '../../lib/i18n/locales');
const locales = readdirSync(localesDir).filter((name) =>
  existsSync(join(localesDir, name, 'landing.json'))
);

function pageStepsIn(locale: string) {
  const resource = JSON.parse(
    readFileSync(join(localesDir, locale, 'landing.json'), 'utf8')
  ) as LandingResource;
  return Object.entries(resource.pages ?? {}).flatMap(([page, entry]) =>
    Object.entries(entry.steps ?? {}).map(([index, step]) => ({
      page,
      index,
      step,
    }))
  );
}

describe('translated landing page steps', () => {
  it('covers every supported language', () => {
    expect([...locales].sort()).toEqual([...SUPPORTED_LANGUAGES].sort());
  });

  it.each(locales)(
    'gives every translated step in %s both a title and a body',
    (locale) => {
      const incomplete = pageStepsIn(locale)
        .filter(
          ({ step }) =>
            typeof step.title !== 'string' ||
            step.title === '' ||
            typeof step.body !== 'string' ||
            step.body === ''
        )
        .map(({ page, index }) => `${page}.steps.${index}`);
      expect(incomplete).toEqual([]);
    }
  );

  it.each(locales)(
    'translates the same PowerPoint steps in %s as in English',
    (locale) => {
      const indexesOf = (lng: string) =>
        pageStepsIn(lng)
          .filter(({ page }) => page === 'powerpoint-to-anki')
          .map(({ index }) => index);
      expect(indexesOf(locale)).toEqual(indexesOf('en'));
      expect(indexesOf('en')).toEqual(['0', '1', '2']);
    }
  );
});
