import { fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import { UploadPage } from './UploadPage';
import { mockDevice } from '../../test/mockDevice';

vi.mock('./components/UploadForm/UploadForm', () => ({
  default: () => <div data-testid="upload-form-stub" />,
}));

const trackMock = vi.fn();
vi.mock('../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => trackMock(...args),
}));

vi.mock('../../lib/hooks/useAiGift', () => ({
  AI_GIFT_QUERY_KEY: ['aiGift'],
  useAiGift: () => null,
}));

type Locals = {
  user?: { id: number; email: string };
  locals?: { patreon: boolean; subscriber: boolean };
};

let fakeData: Locals | undefined;
vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: fakeData,
    isLoading: false,
    error: null,
    isError: false,
    refetch: () => {},
  }),
}));

const page = (queryClient: QueryClient) => (
  <HelmetProvider>
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/upload']}>
        <Routes>
          <Route
            path="/upload"
            element={<UploadPage setErrorMessage={() => {}} />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  </HelmetProvider>
);

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const result = render(page(queryClient));
  return { rerenderPage: () => result.rerender(page(queryClient)) };
}

function photoEvents(name: string) {
  return trackMock.mock.calls.filter(([event]) => event === name);
}

describe('UploadPage how it works before Make better decks', () => {
  beforeEach(() => {
    globalThis.sessionStorage.clear();
    globalThis.localStorage.clear();
    trackMock.mockClear();
    fakeData = undefined;
  });

  it('points an iPhone visitor at the app under the Open in Anki step', () => {
    const restoreDevice = mockDevice('iphone');
    try {
      renderPage();
      const link = screen.getByRole('link', {
        name: 'On iPhone or iPad? Build decks on your device with the 2anki app →',
      });
      expect(link).toHaveAttribute('href', '/app/');
      fireEvent.click(link);
      expect(trackMock).toHaveBeenCalledWith('home_native_app_link_clicked', {
        placement: 'upload_study_step',
      });
    } finally {
      restoreDevice();
    }
  });

  it.each([
    ['a signed-in free account', { patreon: false, subscriber: false }],
    ['a paying account', { patreon: false, subscriber: true }],
    ['a lifetime account', { patreon: true, subscriber: false }],
  ])(
    'points an iPhone visitor on %s at the app under the Open in Anki step',
    (_label, locals) => {
      const restoreDevice = mockDevice('iphone');
      try {
        fakeData = { user: { id: 1, email: 'a@example.com' }, locals };
        renderPage();
        const step = screen.getByText('Open in Anki').parentElement!;
        expect(
          within(step).getByRole('link', {
            name: 'On iPhone or iPad? Build decks on your device with the 2anki app →',
          })
        ).toHaveAttribute('href', '/app/');
      } finally {
        restoreDevice();
      }
    }
  );

  it('shows no app line under the Open in Anki step on a Mac', () => {
    const restoreDevice = mockDevice('mac');
    try {
      renderPage();
      expect(screen.getByText('Open in Anki')).toBeInTheDocument();
      expect(screen.queryByText(/On iPhone or iPad\?/)).toBeNull();
    } finally {
      restoreDevice();
    }
  });

  it('puts How it works above Make better decks', () => {
    renderPage();
    const howItWorks = screen.getByRole('heading', {
      level: 2,
      name: 'How it works',
    });
    const betterDecks = screen.getByRole('heading', {
      level: 2,
      name: 'Make better decks',
    });

    expect(
      howItWorks.compareDocumentPosition(betterDecks) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('records the photo entry point view once on arrival', () => {
    renderPage();

    expect(photoEvents('photo_entry_point_viewed')).toEqual([
      ['photo_entry_point_viewed', { surface: 'upload_page' }],
    ]);
  });

  it('does not record the view again when the session loads as signed in', () => {
    const { rerenderPage } = renderPage();
    fakeData = {
      user: { id: 42, email: 'reader@example.com' },
      locals: { patreon: false, subscriber: false },
    };
    rerenderPage();

    expect(photoEvents('photo_entry_point_viewed')).toHaveLength(1);
  });

  it('records a click on the photo entry point', () => {
    renderPage();
    fireEvent.click(screen.getByRole('link', { name: 'Photo to deck' }));

    expect(photoEvents('photo_entry_point_clicked')).toEqual([
      ['photo_entry_point_clicked', { surface: 'upload_page' }],
    ]);
  });
});
