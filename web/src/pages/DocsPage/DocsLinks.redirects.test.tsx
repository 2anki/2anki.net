import { render } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { answersWithRedirect } from '../../../scripts/internalLinkRedirects';
import { DocContent } from './DocContent';
import DocsPage from './DocsPage';
import { DocsHome } from './DocsHome';
import { DocsSidebar } from './DocsSidebar';

function redirectingHrefs(container: HTMLElement): string[] {
  const hrefs = Array.from(container.querySelectorAll('a[href]')).map(
    (anchor) => anchor.getAttribute('href') ?? ''
  );
  expect(hrefs.length).toBeGreaterThan(0);
  return hrefs.filter(answersWithRedirect);
}

function renderDoc(slug: string, entry = `/documentation/${slug}/`) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route
            path="/documentation/*"
            element={
              <DocContent slug={slug} setErrorMessage={() => undefined} />
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('docs links point at the final URL', () => {
  it('the sidebar links every page at its trailing-slash URL', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/documentation/']}>
        <DocsSidebar />
      </MemoryRouter>
    );
    expect(redirectingHrefs(container)).toEqual([]);
  });

  it.each([
    ['/documentation/start-here/connect-notion/', 'start-here/connect-notion'],
    ['/documentation/start-here/connect-notion', 'start-here/connect-notion'],
    ['/documentation/reference/privacy', 'reference/privacy'],
    ['/documentation/reference/privacy/', 'reference/privacy'],
    ['/documentation/reference/terms', 'reference/terms'],
    ['/documentation/reference/terms/', 'reference/terms'],
  ])('the docs page at %s marks its sidebar row as current', (entry, slug) => {
    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route
              path="/documentation/*"
              element={<DocsPage setErrorMessage={() => undefined} />}
            />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>
    );
    const sidebar = document.getElementById('docs-sidebar') as HTMLElement;
    expect(
      Array.from(sidebar.querySelectorAll('a[aria-current="page"]')).map(
        (anchor) => anchor.getAttribute('href')
      )
    ).toEqual([`/documentation/${slug}/`]);
  });

  it('the docs home links its guides at their trailing-slash URLs', () => {
    const { container } = render(
      <MemoryRouter>
        <DocsHome />
      </MemoryRouter>
    );
    expect(redirectingHrefs(container)).toEqual([]);
  });

  it.each(['help/limits', 'start-here/what-is-2anki', 'sync/troubleshooting'])(
    'a docs page body and pager link the final URL (%s)',
    (slug) => {
      const { container } = renderDoc(slug);
      expect(redirectingHrefs(container)).toEqual([]);
    }
  );
});
