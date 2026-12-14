import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { describe, expect, it, vi } from 'vitest';
import DocsPage from './DocsPage';

vi.mock('./DocContent', () => ({
  DocContent: ({ slug }: { slug: string }) => <div>doc-content:{slug}</div>,
}));
vi.mock('./DocsHome', () => ({
  DocsHome: () => <div>docs-home</div>,
}));
vi.mock('./DocsSidebar', () => ({
  DocsSidebar: () => <nav>sidebar</nav>,
}));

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

describe('DocsPage', () => {
  it.each([
    '/documentation',
    '/documentation/start-here/connect-notion',
    '/documentation/reference/privacy',
  ])('shows no AI rewrite notice on %s', (path) => {
    renderAt(path);
    expect(
      screen.queryByText(/rewritten with help from AI/i)
    ).not.toBeInTheDocument();
  });
});

describe('DocsPage metadata', () => {
  it('sets a per-doc title and a self-referencing canonical', async () => {
    renderAt('/documentation/start-here/connect-notion');
    await waitFor(() => {
      expect(document.title.endsWith(' — 2anki docs')).toBe(true);
    });
    expect(document.title).not.toBe('Documentation — 2anki docs');
    const canonical = document.head.querySelector('link[rel="canonical"]');
    expect(canonical).toHaveAttribute(
      'href',
      'https://2anki.net/documentation/start-here/connect-notion/'
    );
  });

  it('keeps the trailing-slash canonical when the URL already has one', async () => {
    renderAt('/documentation/start-here/connect-notion/');
    await waitFor(() => {
      expect(
        document.head.querySelector('link[rel="canonical"]')
      ).toHaveAttribute(
        'href',
        'https://2anki.net/documentation/start-here/connect-notion/'
      );
    });
  });

  it('canonicalizes a legacy slug to the page it redirects to', async () => {
    renderAt('/documentation/misc/privacy-policy');
    await waitFor(() => {
      expect(
        document.head.querySelector('link[rel="canonical"]')
      ).toHaveAttribute(
        'href',
        'https://2anki.net/documentation/reference/privacy/'
      );
    });
  });

  it('sets no canonical on a doc that does not exist', async () => {
    renderAt('/documentation/not-a-real/page');
    await waitFor(() => {
      expect(document.title).toBe('Documentation — 2anki docs');
    });
    expect(document.head.querySelector('link[rel="canonical"]')).toBeNull();
  });

  it('uses the generic docs title on the documentation home', async () => {
    renderAt('/documentation');
    await waitFor(() => {
      expect(document.title).toBe('Documentation — 2anki docs');
    });
    const canonical = document.head.querySelector('link[rel="canonical"]');
    expect(canonical).toHaveAttribute(
      'href',
      'https://2anki.net/documentation/'
    );
  });
});
