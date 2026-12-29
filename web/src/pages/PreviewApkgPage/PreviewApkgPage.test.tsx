import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { shouldRetryQuery } from '../../lib/shouldRetryQuery';
import PreviewApkgPage from './PreviewApkgPage';
import { forgetEditDrafts } from './editDrafts';
import styles from './PreviewApkgPage.module.css';

class NoopIntersectionObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}

function renderPage(setError = vi.fn(), key = 'deck.apkg') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: shouldRetryQuery, retryDelay: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/preview/apkg/${key}`]}>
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

function callsTo(fetchMock: ReturnType<typeof vi.fn>, route: string): number {
  return fetchMock.mock.calls.filter(([url]) => String(url).includes(route))
    .length;
}

afterEach(forgetEditDrafts);

describe('PreviewApkgPage', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', NoopIntersectionObserver);
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks once for a deck too large to preview and says so once', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/cards')) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return new Response(
        JSON.stringify({
          message: 'This Anki package is too large to process.',
        }),
        { status: 413, headers: { 'Content-Type': 'application/json' } }
      );
    });
    const { setError } = renderPage();

    expect(
      await screen.findByText('This deck is too large to preview.')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Download it and open it in Anki to see its cards.')
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Try again' })
    ).not.toBeInTheDocument();
    expect(callsTo(fetchMock, '/cards')).toBe(1);
    await waitFor(() => expect(callsTo(fetchMock, '/meta')).toBe(1));
    expect(setError).not.toHaveBeenCalled();
  });

  it('still reports a deck list failure once the cards have loaded', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('/cards')
        ? new Response(
            JSON.stringify({ cards: [], nextCursor: null, total: 0 }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        : new Response(JSON.stringify({ message: 'boom' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          })
    );
    const { setError } = renderPage();

    await waitFor(() => expect(setError).toHaveBeenCalledTimes(1));
    expect(callsTo(fetchMock, '/meta')).toBe(4);
  });

  it('keeps an edit on the card it was made on across a deck filter change', async () => {
    const card = (id: number, deck: string, back: string) => ({
      id,
      ord: 0,
      templateName: 'Card 1',
      deckName: deck,
      deckPath: [deck],
      noteTypeName: 'Basic',
      css: '',
      front: `<div>${deck} front</div>`,
      back: `<div>${deck} front</div><hr>${back}`,
      editable: {
        front: { fieldIndex: 0, fieldName: 'Front', value: `${deck} front` },
        back: { fieldIndex: 1, fieldName: 'Back', value: back },
      },
    });
    const biology = card(100, 'Biology', 'cell');
    const chemistry = card(200, 'Chemistry', 'atom');
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/download-edited')) {
        return new Response(new Blob(['apkg']), { status: 200 });
      }
      if (url.includes('/meta')) {
        return json({
          totalCards: 2,
          decks: [
            { id: 2, fullName: 'Biology', path: ['Biology'], cardCount: 1 },
            { id: 3, fullName: 'Chemistry', path: ['Chemistry'], cardCount: 1 },
          ],
        });
      }
      const cards = url.includes('deck_id=3')
        ? [chemistry]
        : [biology, chemistry];
      return json({ cards, nextCursor: null, total: cards.length });
    });
    class BlobUrl extends URL {
      static createObjectURL = vi.fn(() => 'blob:apkg');
      static revokeObjectURL = vi.fn();
    }
    vi.stubGlobal('URL', BlobUrl);
    renderPage();

    const cardRows = () =>
      within(screen.getByRole('list', { name: 'Cards' })).getAllByRole(
        'button'
      );
    const selectedCard = () =>
      screen.getByRole('region', { name: 'Selected card' });

    const deckSelect = await screen.findByRole('combobox');
    fireEvent.change(deckSelect, { target: { value: '3' } });
    await waitFor(() => expect(cardRows()).toHaveLength(1));
    expect(selectedCard()).toHaveTextContent('Chemistry');
    fireEvent.click(screen.getByRole('button', { name: /edit back/i }));
    const textarea = screen.getByRole('textbox', { name: 'Back' });
    expect(textarea).toHaveValue('atom');
    fireEvent.change(textarea, { target: { value: 'atom, edited' } });
    fireEvent.blur(textarea);
    fireEvent.change(deckSelect, { target: { value: '' } });
    await waitFor(() => expect(cardRows()).toHaveLength(2));

    fireEvent.click(screen.getByRole('button', { name: /Biology front/ }));
    expect(selectedCard()).toHaveTextContent('Biology');
    expect(within(selectedCard()).queryByText('Edited')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Chemistry front/ }));
    expect(selectedCard()).toHaveTextContent('Chemistry');
    expect(within(selectedCard()).getByText('Edited')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /download deck/i }));
    await waitFor(() => expect(callsTo(fetchMock, '/download-edited')).toBe(1));
    const [, init] = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('/download-edited')
    ) as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      edits: [{ cardId: 200, fields: [{ index: 1, value: 'atom, edited' }] }],
    });
  }, 15_000);

  it('names the deck, steps through its cards and leaves one out of the download', async () => {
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
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/download-edited')) {
        return new Response(new Blob(['apkg']), { status: 200 });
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
      const cards = [card(10, 'Atenolol'), card(11, 'Propranolol')];
      return json({ cards, nextCursor: null, total: 2 });
    });
    class BlobUrl extends URL {
      static createObjectURL = vi.fn(() => 'blob:apkg');
      static revokeObjectURL = vi.fn();
    }
    vi.stubGlobal('URL', BlobUrl);
    renderPage();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Pharmacology' })
    ).toBeInTheDocument();
    const selected = () =>
      screen.getByRole('region', { name: 'Selected card' });
    expect(selected()).toHaveTextContent('1 of 2');
    expect(
      screen.getByRole('button', { name: 'Previous card' })
    ).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Next card' }));
    expect(selected()).toHaveTextContent('2 of 2');
    expect(screen.getByRole('button', { name: /Propranolol/ })).toHaveAttribute(
      'aria-current',
      'true'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Leave out' }));
    expect(within(selected()).getByRole('status')).toHaveTextContent(
      'This card is left out of the download.'
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Download deck (1 card)' })
    );
    await waitFor(() => expect(callsTo(fetchMock, '/download-edited')).toBe(1));
    const [, init] = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('/download-edited')
    ) as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      edits: [{ cardId: 11, deleted: true }],
    });
  }, 15_000);

  describe('picking a card from the list', () => {
    const cardFor = (id: number) => ({
      id,
      ord: 0,
      templateName: 'Card 1',
      deckName: 'Pharmacology',
      deckPath: ['Pharmacology'],
      noteTypeName: 'Basic',
      css: '',
      front: '<div>Question ' + id + '</div>',
      back: '<div>Question ' + id + '</div><hr>answer',
      editable: {
        front: { fieldIndex: 0, fieldName: 'Front', value: 'Question ' + id },
        back: { fieldIndex: 1, fieldName: 'Back', value: 'answer' },
      },
    });

    const jsdomScrollIntoView = HTMLElement.prototype.scrollIntoView;
    let scrollIntoView: ReturnType<
      typeof vi.fn<(arg?: boolean | ScrollIntoViewOptions) => void>
    >;

    beforeEach(() => {
      scrollIntoView = vi.fn<(arg?: boolean | ScrollIntoViewOptions) => void>();
      HTMLElement.prototype.scrollIntoView = scrollIntoView;
      fetchMock.mockImplementation(async (url: string) => {
        const body = url.includes('/meta')
          ? {
              totalCards: 30,
              decks: [
                {
                  id: 2,
                  fullName: 'Pharmacology',
                  path: ['Pharmacology'],
                  cardCount: 30,
                },
              ],
            }
          : {
              cards: Array.from({ length: 30 }, (_, i) => cardFor(i + 1)),
              nextCursor: null,
              total: 30,
            };
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });
    });

    afterEach(() => {
      HTMLElement.prototype.scrollIntoView = jsdomScrollIntoView;
      vi.restoreAllMocks();
    });

    function stubViewport({
      wide,
      reducedMotion = false,
    }: {
      wide: boolean;
      reducedMotion?: boolean;
    }) {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches:
          (query === '(min-width: 940px)' && wide) ||
          (query === '(prefers-reduced-motion: reduce)' && reducedMotion),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
    }

    async function panelAt(top: number, key?: string) {
      renderPage(vi.fn(), key);
      const panel = await screen.findByRole('region', {
        name: 'Selected card',
      });
      vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(0, top, 600, 400)
      );
      return panel;
    }

    describe('with the list and the card side by side', () => {
      beforeEach(() => stubViewport({ wide: true }));

      it('keeps the selected card pinned in view beside the list', async () => {
        const panel = await panelAt(0);

        expect(panel).toHaveClass(styles.detailSticky);
      });

      it('pins the card beside the list for a converted deck too', async () => {
        const panel = await panelAt(0, 'converted-deck-key');

        expect(panel).toHaveClass(styles.detailSticky);
      });

      it('shows the picked card without moving the page or the focus', async () => {
        const panel = await panelAt(72);
        const row = screen.getByRole('button', { name: /Question 28/ });
        row.focus();

        fireEvent.click(row);

        expect(panel).toHaveTextContent('28 of 30');
        await waitFor(() =>
          expect(
            within(panel)
              .getByTitle(/^Card preview/)
              .getAttribute('srcdoc')
          ).toContain('<div>Question 28</div>')
        );
        expect(scrollIntoView).not.toHaveBeenCalled();
        expect(row).toHaveFocus();
      });

      it('opens a newly picked card at its top', async () => {
        const panel = await panelAt(72);
        panel.scrollTop = 500;

        fireEvent.click(screen.getByRole('button', { name: /Question 28/ }));

        expect(panel).toHaveTextContent('28 of 30');
        expect(panel.scrollTop).toBe(0);
      });

      it('opens the first card of a newly chosen deck at its top', async () => {
        fetchMock.mockImplementation(async (url: string) => {
          const otherDeck = url.includes('deck_id=3');
          const body = url.includes('/meta')
            ? {
                totalCards: 35,
                decks: [
                  {
                    id: 2,
                    fullName: 'Pharmacology',
                    path: ['Pharmacology'],
                    cardCount: 30,
                  },
                  {
                    id: 3,
                    fullName: 'Anatomy',
                    path: ['Anatomy'],
                    cardCount: 5,
                  },
                ],
              }
            : {
                cards: otherDeck
                  ? Array.from({ length: 5 }, (_, i) => cardFor(i + 31))
                  : Array.from({ length: 30 }, (_, i) => cardFor(i + 1)),
                nextCursor: null,
                total: otherDeck ? 5 : 30,
              };
          return new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        });
        await panelAt(72);
        const deckSelect = await screen.findByRole('combobox');
        const findPanel = () =>
          screen.findByRole('region', { name: 'Selected card' });
        fireEvent.change(deckSelect, { target: { value: '3' } });
        await waitFor(async () =>
          expect(await findPanel()).toHaveTextContent('1 of 5')
        );
        fireEvent.change(deckSelect, { target: { value: '' } });
        await waitFor(async () =>
          expect(await findPanel()).toHaveTextContent('1 of 30')
        );
        const panel = await findPanel();
        panel.scrollTop = 500;

        fireEvent.change(deckSelect, { target: { value: '3' } });

        await waitFor(() => expect(panel).toHaveTextContent('1 of 5'));
        expect(panel.scrollTop).toBe(0);
      });
    });

    describe('with the card stacked above the list', () => {
      beforeEach(() => stubViewport({ wide: false }));

      it('keeps the stacked layout', async () => {
        const panel = await panelAt(0);

        expect(panel).not.toHaveClass(styles.detailSticky);
      });

      it('scrolls the selected card into view and focus when the row is far down the list', async () => {
        const panel = await panelAt(-2400);

        fireEvent.click(screen.getByRole('button', { name: /Question 28/ }));

        expect(panel).toHaveTextContent('28 of 30');
        await waitFor(() =>
          expect(
            within(panel)
              .getByTitle(/^Card preview/)
              .getAttribute('srcdoc')
          ).toContain('<div>Question 28</div>')
        );
        expect(scrollIntoView).toHaveBeenCalledWith({
          block: 'start',
          behavior: 'smooth',
        });
        expect(panel).toHaveFocus();
      });

      it('jumps instead of animating when reduced motion is asked for', async () => {
        stubViewport({ wide: false, reducedMotion: true });
        await panelAt(-2400);

        fireEvent.click(screen.getByRole('button', { name: /Question 28/ }));

        expect(scrollIntoView).toHaveBeenCalledWith({
          block: 'start',
          behavior: 'auto',
        });
      });

      it('leaves the page where it is when the selected card is already in view', async () => {
        const panel = await panelAt(120);

        fireEvent.click(screen.getByRole('button', { name: /Question 3\b/ }));

        expect(panel).toHaveTextContent('3 of 30');
        expect(scrollIntoView).not.toHaveBeenCalled();
        expect(panel).not.toHaveFocus();
      });
    });
  });

  it('reads each card front once as more pages of the list arrive', async () => {
    let revealSentinel: () => void = () => {};
    class TriggerableIntersectionObserver {
      constructor(callback: IntersectionObserverCallback) {
        revealSentinel = () =>
          callback(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver
          );
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal('IntersectionObserver', TriggerableIntersectionObserver);
    const cardFor = (id: number) => ({
      id,
      ord: 0,
      templateName: 'Card 1',
      deckName: 'Pharmacology',
      deckPath: ['Pharmacology'],
      noteTypeName: 'Basic',
      css: '',
      front: '<div>Question ' + id + '</div>',
      back: '<div>Question ' + id + '</div><hr>answer',
    });
    fetchMock.mockImplementation(async (url: string) => {
      const secondPage = url.includes('cursor=3');
      const body = url.includes('/meta')
        ? { totalCards: 6, decks: [] }
        : {
            cards: (secondPage ? [4, 5, 6] : [1, 2, 3]).map(cardFor),
            nextCursor: secondPage ? null : 3,
            total: 6,
          };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const parse = vi.spyOn(DOMParser.prototype, 'parseFromString');
    renderPage();

    expect(
      await screen.findByRole('button', { name: /Question 3/ })
    ).toBeInTheDocument();
    revealSentinel();
    expect(
      await screen.findByRole('button', { name: /Question 6/ })
    ).toBeInTheDocument();

    const parsesOf = (id: number) =>
      parse.mock.calls.filter(
        ([html]) => html === '<div>Question ' + id + '</div>'
      ).length;
    expect([1, 2, 3, 4, 5, 6].map(parsesOf)).toEqual([1, 1, 1, 1, 1, 1]);
    parse.mockRestore();
  });

  it('keeps retrying a network failure and offers to try again', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    renderPage();

    expect(
      await screen.findByRole('button', { name: 'Try again' })
    ).toBeInTheDocument();
    expect(callsTo(fetchMock, '/cards')).toBe(4);
  });

  describe('stepping past the loaded cards and the header states', () => {
    const cardFor = (id: number) => ({
      id,
      ord: 0,
      templateName: 'Card 1',
      deckName: 'Pharmacology',
      deckPath: ['Pharmacology'],
      noteTypeName: 'Basic',
      css: '',
      front: '<div>Question ' + id + '</div>',
      back: '<div>Question ' + id + '</div><hr>answer',
      editable: {
        front: { fieldIndex: 0, fieldName: 'Front', value: 'Question ' + id },
        back: { fieldIndex: 1, fieldName: 'Back', value: 'answer' },
      },
    });
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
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
    const selected = () =>
      screen.getByRole('region', { name: 'Selected card' });

    it('fetches the next batch when Next reaches the last loaded card', async () => {
      fetchMock.mockImplementation(async (url: string) => {
        if (url.includes('/meta')) return json(meta(3));
        if (url.includes('cursor=2')) {
          return json({ cards: [cardFor(3)], nextCursor: null, total: 3 });
        }
        return json({
          cards: [cardFor(1), cardFor(2)],
          nextCursor: 2,
          total: 3,
        });
      });
      renderPage();

      await waitFor(() => expect(selected()).toHaveTextContent('1 of 3'));
      const next = () => screen.getByRole('button', { name: 'Next card' });
      fireEvent.click(next());
      expect(selected()).toHaveTextContent('2 of 3');
      expect(next()).toBeEnabled();

      fireEvent.click(next());
      fireEvent.click(next());
      await waitFor(() => expect(selected()).toHaveTextContent('3 of 3'));
      expect(
        screen.getByRole('button', { name: /Question 3/ })
      ).toHaveAttribute('aria-current', 'true');
      expect(callsTo(fetchMock, '/cards')).toBe(2);
      expect(next()).toBeDisabled();
    });

    it('shows a finished empty deck as empty, not as loading', async () => {
      fetchMock.mockImplementation(async (url: string) =>
        url.includes('/meta')
          ? json({ totalCards: 0, decks: [] })
          : json({ cards: [], nextCursor: null, total: 0 })
      );
      renderPage();

      expect(await screen.findByText('Empty deck')).toBeInTheDocument();
      await waitFor(() =>
        expect(screen.queryByText('Loading your deck')).not.toBeInTheDocument()
      );
      expect(screen.getByText('0', { selector: 'span' })).toBeInTheDocument();
    });

    it('says the deck is loading while its card count is on the way', async () => {
      fetchMock.mockImplementation((url: string) =>
        url.includes('/meta')
          ? new Promise<Response>(() => {})
          : Promise.resolve(
              json({ cards: [cardFor(1)], nextCursor: null, total: 1 })
            )
      );
      renderPage();

      await waitFor(() => expect(selected()).toHaveTextContent('1 of 1'));
      expect(screen.getByText('Loading your deck')).toBeInTheDocument();
      expect(screen.queryByText('Empty deck')).not.toBeInTheDocument();
    });

    it('draws one arrow on the back link when the deck fails to load', async () => {
      fetchMock.mockImplementation(
        async () =>
          new Response(JSON.stringify({ message: 'too large' }), {
            status: 413,
            headers: { 'Content-Type': 'application/json' },
          })
      );
      renderPage();

      const back = await screen.findByRole('link', {
        name: 'Back to My decks',
      });
      await screen.findByText('This deck is too large to preview.');
      expect(back.querySelectorAll('svg')).toHaveLength(1);
    });

    it('draws the same single arrow on the back link of a loaded deck', async () => {
      fetchMock.mockImplementation(async (url: string) =>
        url.includes('/meta')
          ? json(meta(1))
          : json({ cards: [cardFor(1)], nextCursor: null, total: 1 })
      );
      renderPage();

      await waitFor(() => expect(selected()).toHaveTextContent('1 of 1'));
      const back = screen.getByRole('link', { name: 'Back to My decks' });
      expect(back.querySelectorAll('svg')).toHaveLength(1);
    });
  });
});

describe('PreviewApkgPage Hotjar suppression', () => {
  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', NoopIntersectionObserver);
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    const syntheticCard = (id: number, deck: string) => ({
      id,
      ord: 0,
      templateName: 'Synthetic Type',
      deckName: deck,
      deckPath: [deck],
      noteTypeName: 'Basic',
      css: '',
      front: `<div>front ${id}</div>`,
      back: `<div>back ${id}</div>`,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/meta')) {
          return json({
            totalCards: 2,
            decks: [
              {
                id: 2,
                fullName: 'synthetic-deck-a',
                path: ['synthetic-deck-a'],
                cardCount: 1,
              },
              {
                id: 3,
                fullName: 'synthetic-deck-b',
                path: ['synthetic-deck-b'],
                cardCount: 1,
              },
            ],
          });
        }
        const cards = [
          syntheticCard(100, 'synthetic-deck-a'),
          syntheticCard(200, 'synthetic-deck-b'),
        ];
        return json({ cards, nextCursor: null, total: cards.length });
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('suppresses deck names in the deck filter and the card list', async () => {
    renderPage();

    const deckSelect = await screen.findByRole('combobox');
    expect(deckSelect).toHaveAttribute('data-hj-suppress');
    const list = await screen.findByRole('list', { name: 'Cards' });
    const meta = await within(list).findAllByText(/synthetic-deck-a/);
    expect(meta[0].closest('[data-hj-suppress]')).not.toBeNull();
  });
});
