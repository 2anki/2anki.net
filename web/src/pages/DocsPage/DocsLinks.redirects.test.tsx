import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { answersWithRedirect } from '../../../scripts/internalLinkRedirects';
import { DocContent } from './DocContent';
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
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/documentation/*" element={<DocContent slug={slug} />} />
      </Routes>
    </MemoryRouter>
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

  it('the sidebar marks the open page as current at its served URL', () => {
    const { container } = render(
      <MemoryRouter
        initialEntries={['/documentation/start-here/connect-notion/']}
      >
        <DocsSidebar activeSlug="start-here/connect-notion" />
      </MemoryRouter>
    );
    expect(
      container.querySelector('a[aria-current="page"]')?.getAttribute('href')
    ).toBe('/documentation/start-here/connect-notion/');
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
