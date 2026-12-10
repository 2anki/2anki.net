import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import i18n, {
  SUPPORTED_LANGUAGES,
  type SupportedLanguage,
} from '../../lib/i18n';
import DocsPage from './DocsPage';

const WEB_SRC = join(__dirname, '../..');
const LOCALES_DIR = join(WEB_SRC, 'lib/i18n/locales');
const THIS_FILE = relative(WEB_SRC, __filename);

function renderAt(path: string) {
  return render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/documentation/*" element={<DocsPage />} />
        </Routes>
      </MemoryRouter>
    </HelmetProvider>
  );
}

const FORMER_NOTICE: Record<SupportedLanguage, { text: string; link: string }> =
  {
    en: {
      text: 'These docs are being rewritten with help from AI',
      link: 'open an issue',
    },
    de: {
      text: 'Diese Docs werden mit Hilfe von KI neu geschrieben',
      link: 'öffne ein Issue',
    },
    es: {
      text: 'Estos docs se están reescribiendo con ayuda de IA',
      link: 'abre un issue',
    },
    ja: {
      text: 'このドキュメントは AI の助けを借りて書き直しています',
      link: 'Issue を開いてください',
    },
    fr: {
      text: "Ces docs sont en cours de réécriture avec l'aide de l'IA",
      link: 'ouvre un ticket',
    },
    pt: {
      text: 'Estes docs estão sendo reescritos com ajuda de IA',
      link: 'abra uma issue',
    },
    ru: {
      text: 'Эта документация переписывается с помощью ИИ',
      link: 'открой issue',
    },
    it: {
      text: "Questi docs sono in fase di riscrittura con l'aiuto dell'IA",
      link: 'apri un issue',
    },
    nl: {
      text: 'Deze docs worden herschreven met hulp van AI',
      link: 'open een issue',
    },
    pl: {
      text: 'Te docs są przepisywane z pomocą AI',
      link: 'otwórz zgłoszenie',
    },
  };

const ADDRESSES = [
  '/documentation',
  '/documentation/start-here/connect-notion',
  '/documentation/reference/privacy',
  '/documentation/reference/terms',
  '/documentation/misc/privacy-policy',
  '/documentation/misc/terms-of-service',
];

const ROUTES = ADDRESSES.flatMap((address) => [address, `${address}/`]);

const LOCALE_CASES = SUPPORTED_LANGUAGES.map((language) => ({
  language,
  ...FORMER_NOTICE[language],
}));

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

  describe.each(LOCALE_CASES)('in $language', ({ language, text, link }) => {
    it.each(ROUTES)('renders %s with no notice', async (path) => {
      await act(() => i18n.changeLanguage(language));
      renderAt(path);
      expect(
        await screen.findByRole('heading', { level: 1 })
      ).toBeInTheDocument();
      expect(document.body.textContent).not.toContain(text);
      expect(
        screen.queryByRole('link', { name: link })
      ).not.toBeInTheDocument();
    });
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
