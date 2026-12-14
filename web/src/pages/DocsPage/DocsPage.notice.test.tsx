import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import i18n, { SUPPORTED_LANGUAGES } from '../../lib/i18n';
import DocsPage from './DocsPage';

const WEB_SRC = join(__dirname, '../..');
const LOCALES_DIR = join(WEB_SRC, 'lib/i18n/locales');
const THIS_FILE = relative(WEB_SRC, __filename);

function renderAt(path: string) {
  return render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/documentation/*"
            element={<DocsPage setErrorMessage={() => undefined} />}
          />
        </Routes>
      </MemoryRouter>
    </HelmetProvider>
  );
}

const FORMER_NOTICE = {
  en: {
    text: 'These docs are being rewritten with help from AI',
    link: 'open an issue',
  },
  de: {
    text: 'Diese Docs werden mit Hilfe von KI neu geschrieben',
    link: 'öffne ein Issue',
  },
  ja: {
    text: 'このドキュメントは AI の助けを借りて書き直しています',
    link: 'Issue を開いてください',
  },
} as const;

const ADDRESSES = [
  '/documentation',
  '/documentation/start-here/connect-notion',
  '/documentation/reference/privacy',
  '/documentation/reference/terms',
  '/documentation/misc/privacy-policy',
  '/documentation/misc/terms-of-service',
];

const RENDER_CASES: Array<[keyof typeof FORMER_NOTICE, string]> = [
  ...ADDRESSES.flatMap((address): Array<['en', string]> => [
    ['en', address],
    ['en', `${address}/`],
  ]),
  ['de', '/documentation'],
  ['ja', '/documentation'],
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|css|json)$/.test(entry.name) ? [path] : [];
  });
}

describe('DocsPage without the AI rewrite notice', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each(RENDER_CASES)(
    'in %s renders %s with no notice',
    async (language, path) => {
      const { text, link } = FORMER_NOTICE[language];
      await act(() => i18n.changeLanguage(language));
      renderAt(path);
      expect(
        await screen.findByRole('heading', { level: 1 })
      ).toBeInTheDocument();
      expect(document.body.textContent).not.toContain(text);
      expect(
        screen.queryByRole('link', { name: link })
      ).not.toBeInTheDocument();
    }
  );

  it('keeps the GitHub issue and support email links in the docs home footer', async () => {
    renderAt('/documentation');
    expect(
      await screen.findByRole('link', { name: 'open an issue on GitHub' })
    ).toHaveAttribute('href', 'https://github.com/2anki/server/issues/new');
    expect(
      screen.getByRole('link', { name: 'support@2anki.net' })
    ).toHaveAttribute('href', 'mailto:support@2anki.net');
  });
});

describe('the AI rewrite notice is gone from the source', () => {
  it.each(SUPPORTED_LANGUAGES)('%s docs.json has no wip key', (language) => {
    const docs: Record<string, unknown> = JSON.parse(
      readFileSync(join(LOCALES_DIR, language, 'docs.json'), 'utf8')
    );
    expect(Object.hasOwn(docs, 'wip')).toBe(false);
  });

  it('no file under web/src references the notice component or its key', () => {
    const references = sourceFiles(WEB_SRC)
      .map((path) => relative(WEB_SRC, path))
      .filter((path) => path !== THIS_FILE)
      .filter((path) => {
        const source = readFileSync(join(WEB_SRC, path), 'utf8');
        return source.includes('WipBanner') || source.includes('docs:wip');
      });
    expect(references).toEqual([]);
  });
});
