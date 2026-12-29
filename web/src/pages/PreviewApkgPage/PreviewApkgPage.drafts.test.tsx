import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Link,
  MemoryRouter,
  Route,
  Routes,
  useNavigate,
} from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import PreviewApkgPage from './PreviewApkgPage';
import { forgetEditDrafts } from './editDrafts';

class NoopIntersectionObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}

const card = (id: number, front: string) => ({
  id,
  ord: 0,
  templateName: 'Card 1',
  deckName: 'Pharmacology',
  deckPath: ['Pharmacology'],
  noteTypeName: 'Basic',
  css: '',
  front: `<div>${front}</div>`,
  back: `<div>${front}</div><hr>answer`,
  editable: {
    front: { fieldIndex: 0, fieldName: 'Front', value: front },
    back: { fieldIndex: 1, fieldName: 'Back', value: 'answer' },
  },
});

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

function BrowserBack() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(-1)}>
      Browser back
    </button>
  );
}

function renderPage(key: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/downloads', `/preview/apkg/${key}`]}>
        <BrowserBack />
        <Routes>
          <Route
            path="/downloads"
            element={<Link to={`/preview/apkg/${key}`}>Open preview</Link>}
          />
          <Route
            path="/preview/apkg/:key"
            element={<PreviewApkgPage setError={vi.fn()} />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function downloadEditedBody(fetchMock: ReturnType<typeof vi.fn>) {
  const call = fetchMock.mock.calls.find(([url]) =>
    String(url).includes('/download-edited')
  ) as [string, RequestInit];
  return JSON.parse(String(call[1].body));
}

async function leaveOutSecondCard() {
  fireEvent.click(await screen.findByRole('button', { name: /Propranolol/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Leave out' }));
  expect(screen.getByRole('button', { name: 'Restore all' })).toBeVisible();
}

describe('PreviewApkgPage edits across navigation and refusals', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let downloadHeaders: Record<string, string>;

  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', NoopIntersectionObserver);
    downloadHeaders = {};
    fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/download-edited')) {
        return new Response('apkg', {
          status: 200,
          headers: downloadHeaders,
        });
      }
      if (url.includes('/meta')) {
        return json({
          totalCards: 2,
          decks: [
            {
              id: 2,
              fullName: 'Pharmacology',
              path: ['Pharmacology'],
              cardCount: 2,
            },
          ],
        });
      }
      return json({
        cards: [card(10, 'Atenolol'), card(11, 'Propranolol')],
        nextCursor: null,
        total: 2,
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    class BlobUrl extends URL {
      static createObjectURL = vi.fn(() => 'blob:apkg');
      static revokeObjectURL = vi.fn();
    }
    vi.stubGlobal('URL', BlobUrl);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  afterEach(() => {
    forgetEditDrafts();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps a left-out card after Back to My decks and reopening the preview', async () => {
    renderPage('link-back.apkg');
    await leaveOutSecondCard();

    fireEvent.click(screen.getByRole('link', { name: 'Back to My decks' }));
    fireEvent.click(await screen.findByRole('link', { name: 'Open preview' }));

    expect(
      await screen.findByRole('button', { name: 'Restore all' })
    ).toBeVisible();
    fireEvent.click(
      screen.getByRole('button', { name: 'Download deck (1 card)' })
    );
    await waitFor(() =>
      expect(downloadEditedBody(fetchMock)).toEqual({
        edits: [{ cardId: 11, deleted: true }],
      })
    );
  }, 15_000);

  it('keeps a left-out card after browser Back and Forward', async () => {
    renderPage('browser-back.apkg');
    await leaveOutSecondCard();

    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }));
    fireEvent.click(await screen.findByRole('link', { name: 'Open preview' }));

    expect(
      await screen.findByRole('button', { name: /Propranolol/ })
    ).toHaveTextContent(/left out/i);
    fireEvent.click(
      screen.getByRole('button', { name: 'Download deck (1 card)' })
    );
    await waitFor(() =>
      expect(downloadEditedBody(fetchMock)).toEqual({
        edits: [{ cardId: 11, deleted: true }],
      })
    );
  }, 15_000);

  it('reopens a preview left without edits clean', async () => {
    renderPage('clean.apkg');
    await screen.findByRole('button', { name: /Propranolol/ });

    fireEvent.click(screen.getByRole('link', { name: 'Back to My decks' }));
    fireEvent.click(await screen.findByRole('link', { name: 'Open preview' }));

    await screen.findByRole('button', { name: /Propranolol/ });
    expect(screen.queryByRole('button', { name: 'Restore all' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Download deck' })
    ).toBeInTheDocument();
  }, 15_000);

  it('forgets restored edits once the preview is left', async () => {
    renderPage('restored.apkg');
    await leaveOutSecondCard();
    fireEvent.click(screen.getByRole('button', { name: 'Restore all' }));

    fireEvent.click(screen.getByRole('link', { name: 'Back to My decks' }));
    fireEvent.click(await screen.findByRole('link', { name: 'Open preview' }));

    expect(
      await screen.findByRole('button', { name: /Propranolol/ })
    ).not.toHaveTextContent(/left out/i);
    expect(screen.queryByRole('button', { name: 'Restore all' })).toBeNull();
  }, 15_000);

  it('says how many changes were left out of a download that saved', async () => {
    downloadHeaders = { 'X-Edits-Applied': '1', 'X-Edits-Refused': '2' };
    renderPage('partial.apkg');
    await leaveOutSecondCard();

    fireEvent.click(
      screen.getByRole('button', { name: 'Download deck (1 card)' })
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Downloaded, but 2 of your changes could not be added to the file.'
    );
    expect(screen.getByRole('button', { name: 'Restore all' })).toBeVisible();
  }, 15_000);

  it('says nothing was downloaded when every change was refused', async () => {
    downloadHeaders = { 'X-Edits-Applied': '0', 'X-Edits-Refused': '1' };
    renderPage('refused.apkg');
    await leaveOutSecondCard();

    fireEvent.click(
      screen.getByRole('button', { name: 'Download deck (1 card)' })
    );

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'Nothing downloaded: none of your changes could be added to this deck.'
    );
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    expect(
      within(screen.getByRole('list', { name: 'Cards' })).getByRole('button', {
        name: /Propranolol/,
      })
    ).toHaveTextContent(/left out/i);
  }, 15_000);

  it('shows no refusal notice when every change was applied', async () => {
    downloadHeaders = { 'X-Edits-Applied': '1', 'X-Edits-Refused': '0' };
    renderPage('applied.apkg');
    await leaveOutSecondCard();

    fireEvent.click(
      screen.getByRole('button', { name: 'Download deck (1 card)' })
    );

    await waitFor(() =>
      expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1)
    );
    expect(screen.queryByRole('alert')).toBeNull();
  }, 15_000);
});
