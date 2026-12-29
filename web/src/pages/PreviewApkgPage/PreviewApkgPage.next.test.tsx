import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { shouldRetryQuery } from '../../lib/shouldRetryQuery';
import PreviewApkgPage from './PreviewApkgPage';

class NoopIntersectionObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}

function renderPage(setError = vi.fn()) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: shouldRetryQuery, retryDelay: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/preview/apkg/deck.apkg']}>
        <Routes>
          <Route
            path="/preview/apkg/:key"
            element={<PreviewApkgPage setError={setError} />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  return { setError };
}

const cardFor = (id: number, deck = 'Pharmacology') => ({
  id,
  ord: 0,
  templateName: 'Card 1',
  deckName: deck,
  deckPath: [deck],
  noteTypeName: 'Basic',
  css: '',
  front: '<div>Question ' + id + '</div>',
  back: '<div>Question ' + id + '</div><hr>answer',
  editable: {
    front: { fieldIndex: 0, fieldName: 'Front', value: 'Question ' + id },
    back: { fieldIndex: 1, fieldName: 'Back', value: 'answer' },
  },
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const meta = (totalCards: number) => ({
  totalCards,
  decks: [
    {
      id: 2,
      fullName: 'Pharmacology',
      path: ['Pharmacology'],
      cardCount: totalCards,
    },
  ],
});

const selected = () => screen.getByRole('region', { name: 'Selected card' });
const next = () => screen.getByRole('button', { name: 'Next card' });

describe('PreviewApkgPage Next at the last loaded card', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  const cardsCalls = (match: (url: string) => boolean) =>
    fetchMock.mock.calls.filter(
      ([url]) => String(url).includes('/cards') && match(String(url))
    ).length;

  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', NoopIntersectionObserver);
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches the next batch once for two quick Next clicks', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/meta')) return json(meta(3));
      if (url.includes('cursor=2')) {
        return json({ cards: [cardFor(3)], nextCursor: null, total: 3 });
      }
      return json({ cards: [cardFor(1), cardFor(2)], nextCursor: 2, total: 3 });
    });
    renderPage();

    await waitFor(() => expect(selected()).toHaveTextContent('1 of 3'));
    fireEvent.click(next());
    fireEvent.click(next());
    fireEvent.click(next());

    await waitFor(() => expect(selected()).toHaveTextContent('3 of 3'));
    expect(cardsCalls((url) => url.includes('cursor=2'))).toBe(1);
  });

  it('reports a failed next batch, stays on the card and keeps Next enabled', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/meta')) return json(meta(3));
      if (url.includes('cursor=2')) return json({ message: 'boom' }, 500);
      return json({ cards: [cardFor(1), cardFor(2)], nextCursor: 2, total: 3 });
    });
    const { setError } = renderPage();

    await waitFor(() => expect(selected()).toHaveTextContent('1 of 3'));
    fireEvent.click(next());
    fireEvent.click(next());

    await waitFor(() => expect(setError).toHaveBeenCalled());
    expect(selected()).toHaveTextContent('2 of 3');
    expect(next()).toBeEnabled();
  });

  it("fetches the chosen deck's next batch when a deck filter is on", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/meta')) {
        return json({
          totalCards: 4,
          decks: [
            {
              id: 2,
              fullName: 'Pharmacology',
              path: ['Pharmacology'],
              cardCount: 1,
            },
            { id: 3, fullName: 'Anatomy', path: ['Anatomy'], cardCount: 3 },
          ],
        });
      }
      if (url.includes('deck_id=3') && url.includes('cursor=2')) {
        return json({
          cards: [cardFor(13, 'Anatomy')],
          nextCursor: null,
          total: 3,
        });
      }
      if (url.includes('deck_id=3')) {
        return json({
          cards: [cardFor(11, 'Anatomy'), cardFor(12, 'Anatomy')],
          nextCursor: 2,
          total: 3,
        });
      }
      return json({ cards: [cardFor(1)], nextCursor: null, total: 1 });
    });
    renderPage();

    await waitFor(() => expect(selected()).toHaveTextContent('1 of 1'));
    fireEvent.change(await screen.findByRole('combobox'), {
      target: { value: '3' },
    });
    await waitFor(() => expect(selected()).toHaveTextContent('1 of 3'));
    fireEvent.click(next());
    fireEvent.click(next());

    await waitFor(() => expect(selected()).toHaveTextContent('3 of 3'));
    expect(screen.getByRole('button', { name: /Question 13/ })).toHaveAttribute(
      'aria-current',
      'true'
    );
    expect(
      cardsCalls((url) => url.includes('deck_id=3') && url.includes('cursor=2'))
    ).toBe(1);
  });

  it('shows no count and no loading text when the card count request fails', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('/meta')
        ? json({ message: 'boom' }, 500)
        : json({ cards: [cardFor(1)], nextCursor: null, total: 1 })
    );
    const { setError } = renderPage();

    await waitFor(() => expect(setError).toHaveBeenCalled());
    expect(selected()).toHaveTextContent('1 of 1');
    expect(screen.queryByText('Loading your deck')).not.toBeInTheDocument();
    const headerCounts = screen
      .getByRole('heading', { level: 1 })
      .parentElement?.querySelector('p');
    expect(headerCounts).toBeEmptyDOMElement();
  });
});
