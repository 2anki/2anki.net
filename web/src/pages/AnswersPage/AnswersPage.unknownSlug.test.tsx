import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AnswersPage from './AnswersPage';

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

const values = (selector: string, attribute: string) =>
  Array.from(document.head.querySelectorAll(selector)).map((el) =>
    el.getAttribute(attribute)
  );

afterEach(() => {
  vi.unstubAllGlobals();
  document.head
    .querySelectorAll('link[rel="canonical"], meta[property="og:url"]')
    .forEach((el) => el.remove());
});

describe('AnswersPage for an unknown slug', () => {
  it('leaves the shell og:url in place and adds no canonical', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response('{}', {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
      )
    );
    const shellOgUrl = document.createElement('meta');
    shellOgUrl.setAttribute('property', 'og:url');
    shellOgUrl.setAttribute('content', 'https://2anki.net');
    document.head.appendChild(shellOgUrl);

    render(
      <QueryClientProvider client={new QueryClient()}>
        <HelmetProvider>
          <MemoryRouter initialEntries={['/answers/does-not-exist']}>
            <Routes>
              <Route
                path="/answers/:slug"
                element={<AnswersPage setErrorMessage={vi.fn()} />}
              />
            </Routes>
          </MemoryRouter>
        </HelmetProvider>
      </QueryClientProvider>
    );

    expect(
      screen.getByRole('heading', { name: 'Page not found' })
    ).toBeInTheDocument();
    expect(values('link[rel="canonical"]', 'href')).toEqual([]);
    expect(values('meta[property="og:url"]', 'content')).toEqual([
      'https://2anki.net',
    ]);
  });
});
