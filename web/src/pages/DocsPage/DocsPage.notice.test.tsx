import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../../lib/i18n';
import DocsPage from './DocsPage';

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

const routes = [
  ['the docs home', '/documentation'],
  ['the privacy policy', '/documentation/reference/privacy'],
  ['the terms of service', '/documentation/reference/terms'],
  ['the legacy privacy address', '/documentation/misc/privacy-policy'],
  ['the legacy terms address', '/documentation/misc/terms-of-service'],
];

const formerNotice = [
  {
    language: 'en',
    text: /rewritten with help from AI/i,
    link: 'open an issue',
  },
  {
    language: 'de',
    text: /mit Hilfe von KI neu geschrieben/i,
    link: 'öffne ein Issue',
  },
  {
    language: 'ja',
    text: /AI の助けを借りて書き直しています/,
    link: 'Issue を開いてください',
  },
];

describe('DocsPage without the AI rewrite notice', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  describe.each(formerNotice)('in $language', ({ language, text, link }) => {
    it.each(routes)('renders %s with no notice', async (_label, path) => {
      await act(() => i18n.changeLanguage(language));
      renderAt(path);
      expect(
        await screen.findByRole('heading', { level: 1 })
      ).toBeInTheDocument();
      expect(screen.queryByText(text)).not.toBeInTheDocument();
      expect(
        screen.queryByRole('link', { name: link })
      ).not.toBeInTheDocument();
    });
  });
});
