import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../lib/i18n';
import { track } from '../../lib/analytics/track';
import DocsPage from './DocsPage';
import { sidebar } from './sidebar';

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));
vi.mock('../UploadPage/components/UploadForm/helpers/sendUpload');

function renderAt(path: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <HelmetProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="/documentation/*"
              element={<DocsPage setErrorMessage={vi.fn()} />}
            />
            <Route path="/image-occlusion" element={<p>occlusion tool</p>} />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>
    </QueryClientProvider>
  );
}

function article(): HTMLElement {
  const found = document.querySelector('article');
  if (found == null) throw new Error('no article rendered');
  return found;
}

function follows(first: Node, second: Node): boolean {
  return (
    (first.compareDocumentPosition(second) &
      Node.DOCUMENT_POSITION_FOLLOWING) ===
    Node.DOCUMENT_POSITION_FOLLOWING
  );
}

describe('DocsPage start', () => {
  beforeEach(() => {
    vi.mocked(track).mockClear();
  });

  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('puts an upload box on "What is 2anki?" under its summary, before the article', () => {
    renderAt('/documentation/start-here/what-is-2anki/');
    const summary = screen.getByText(
      '2anki turns your Notion pages and study files into Anki decks.'
    );
    const fileInput = article().querySelector('input[type="file"]');
    const firstSection = screen.getByRole('heading', {
      level: 2,
      name: 'What you can drop in',
    });
    expect(fileInput).not.toBeNull();
    expect(screen.getByText(/Drop your files here/)).toBeInTheDocument();
    expect(follows(summary, fileInput as Node)).toBe(true);
    expect(follows(fileInput as Node, firstSection)).toBe(true);
  });

  it('opens the image occlusion tool from a button above the video', () => {
    renderAt('/documentation/cards/image-occlusion/');
    const start = screen.getByRole('link', {
      name: 'Open the image occlusion tool',
    });
    const video = article().querySelector('iframe');
    expect(start).toHaveAttribute('href', '/image-occlusion/');
    expect(video).not.toBeNull();
    expect(follows(start, video as Node)).toBe(true);
  });

  it('records which doc the image occlusion start was clicked on', () => {
    renderAt('/documentation/cards/image-occlusion/');
    fireEvent.click(
      screen.getByRole('link', { name: 'Open the image occlusion tool' })
    );
    expect(track).toHaveBeenCalledWith('docs_start_clicked', {
      path: '/documentation/cards/image-occlusion',
    });
    expect(screen.getByText('occlusion tool')).toBeInTheDocument();
  });

  it('keeps the start on the German image occlusion doc, in German', async () => {
    await act(async () => {
      await i18n.changeLanguage('de');
    });
    renderAt('/documentation/cards/image-occlusion/');
    expect(
      screen.getByRole('link', { name: 'Werkzeug für Bildverdeckung öffnen' })
    ).toHaveAttribute('href', '/image-occlusion/');
  });

  it('keeps the upload box on the German "What is 2anki?" doc', async () => {
    await act(async () => {
      await i18n.changeLanguage('de');
    });
    renderAt('/documentation/start-here/what-is-2anki/');
    expect(article().querySelector('input[type="file"]')).not.toBeNull();
  });

  it('puts the upload box on the doc an old "What is 2anki?" link lands on', () => {
    renderAt('/documentation/guides/introduction');
    expect(article().querySelector('input[type="file"]')).not.toBeNull();
  });

  const DOCS_WITHOUT_A_START = sidebar
    .flatMap((group) => group.items)
    .filter((item) => item.href == null)
    .map((item) => item.slug)
    .filter(
      (slug) =>
        slug !== 'start-here/what-is-2anki' && slug !== 'cards/image-occlusion'
    );

  it('adds no start to the docs home', () => {
    renderAt('/documentation/');
    expect(document.querySelector('input[type="file"]')).toBeNull();
    expect(
      screen.queryByRole('link', { name: 'Open the image occlusion tool' })
    ).toBeNull();
  });

  it('checks a non-empty list of docs left without a start', () => {
    expect(DOCS_WITHOUT_A_START.length).toBeGreaterThan(20);
  });

  it.each(DOCS_WITHOUT_A_START)('adds no start to "%s"', (slug) => {
    renderAt(`/documentation/${slug}/`);
    expect(article().querySelector('input[type="file"]')).toBeNull();
    expect(
      screen.queryByRole('link', { name: 'Open the image occlusion tool' })
    ).toBeNull();
  });
});
