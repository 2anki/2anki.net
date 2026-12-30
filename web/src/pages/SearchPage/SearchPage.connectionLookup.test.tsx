import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../../lib/i18n';
import { SUPPORTED_LANGUAGES } from '../../lib/i18n/supportedLanguages';
import { SearchPage } from './SearchPage';

const errorLocales = import.meta.glob<{
  messages: Record<string, { title: string; detail: string }>;
}>('../../lib/i18n/locales/*/errors.json', { eager: true, import: 'default' });

const LOCALES = Object.entries(errorLocales).map(
  ([path, errors]): [string, typeof errors.messages] => [
    /locales\/(\w+)\//.exec(path)?.[1] ?? path,
    errors.messages,
  ]
);

function stubConnectionLookupFailure() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.includes('notion/get-notion-link')) {
        return new Response(
          JSON.stringify({ message: 'TypeError: cannot read properties' }),
          { status: 500, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    })
  );
}

function renderSearchPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <SearchPage setError={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('/notion when the Notion connection lookup fails', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('location', { pathname: '/notion', href: '' });
    stubConnectionLookupFailure();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await i18n.changeLanguage('en');
  });

  it('ships the connection lookup copy in every supported locale', () => {
    expect(LOCALES.map(([lang]) => lang).sort()).toEqual(
      [...SUPPORTED_LANGUAGES].sort()
    );
  });

  it.each(LOCALES)(
    'says the connection check failed in %s, not that a page is unshared',
    async (lang, messages) => {
      await i18n.changeLanguage(lang);

      renderSearchPage();

      const lookupFailed = messages.notionConnectionLookupFailed;
      expect(await screen.findByText(lookupFailed.title)).toBeInTheDocument();
      expect(screen.getByText(lookupFailed.detail)).toBeInTheDocument();
      expect(
        screen.queryByText(messages.notionRequestFailed.detail)
      ).toBeNull();
      expect(screen.queryByText(/\/api\//)).toBeNull();
    }
  );
});
