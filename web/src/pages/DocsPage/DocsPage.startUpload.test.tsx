import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DocsPage from './DocsPage';
import { resetPendingUploadStoreForTests } from '../../lib/upload/pendingUpload';
import { resetLastDeckStoreForTests } from '../../lib/upload/lastDeck';
import { resetLastDeckMoveForTests } from '../../lib/backend/getUserLocals';

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));
vi.mock('../UploadPage/components/UploadForm/helpers/sendUpload');
vi.mock('../UploadPage/components/UploadForm/dropWaitPlan', () => ({
  dropWaitDelays: vi.fn(() => []),
}));
vi.mock('../../lib/hooks/usePassPrices', () => ({
  usePassPrices: () => ({ '24h': '$6', '7d': '$12', '120d': '$29' }),
}));

const inactive = { active: false, email: '', linked_email: '' };

const signedOut = {
  locals: { patreon: false, subscriber: false, subscriptionInfo: inactive },
  linked_email: '',
  features: {},
};

const free = {
  locals: {
    owner: 7,
    patreon: false,
    subscriber: false,
    subscriptionInfo: inactive,
  },
  linked_email: '',
  user: { id: 7, patreon: false },
  features: {},
};

const paying = {
  ...free,
  locals: {
    ...free.locals,
    subscriber: true,
    subscriptionInfo: { ...inactive, active: true },
  },
};

let session: unknown = signedOut;
let usage = { cards_used: 0, cards_limit: 100, unlimited: false };
const sent: FormData[] = [];

class FakeDataTransfer {
  files: File[] = [];
  items = { add: (file: File) => this.files.push(file) };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderDoc() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <HelmetProvider>
        <MemoryRouter
          initialEntries={['/documentation/start-here/what-is-2anki/']}
        >
          <Routes>
            <Route
              path="/documentation/*"
              element={<DocsPage setErrorMessage={vi.fn()} />}
            />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>
    </QueryClientProvider>
  );
}

function chooseNotes(container: HTMLElement) {
  const input = container.querySelector('#pakker') as HTMLInputElement;
  input.removeAttribute('required');
  Object.defineProperty(input, 'files', {
    value: [new File(['Some notes'], 'notes.txt', { type: 'text/plain' })],
    configurable: true,
    writable: true,
  });
  fireEvent.change(input);
}

beforeEach(() => {
  resetPendingUploadStoreForTests();
  resetLastDeckStoreForTests();
  resetLastDeckMoveForTests();
  sent.length = 0;
  session = signedOut;
  usage = { cards_used: 0, cards_limit: 100, unlimited: false };
  globalThis.localStorage.clear();
  vi.stubGlobal('DataTransfer', FakeDataTransfer);
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (url.includes('users/debug/locals')) {
        return Promise.resolve(jsonResponse(session));
      }
      if (url === '/api/users/usage') {
        return Promise.resolve(jsonResponse(usage));
      }
      if (url === '/api/upload/file') {
        sent.push(init?.body as FormData);
        return Promise.resolve(jsonResponse({ message: 'stop' }, 400));
      }
      return Promise.resolve(jsonResponse(null));
    })
  );
});

afterEach(() => {
  globalThis.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('uploading from the "What is 2anki?" doc', () => {
  it.each([
    ['signed-out visitor', signedOut, false],
    ['paying subscriber', paying, true],
  ])('sends a %s upload as a docs upload', async (_who, who, unlimited) => {
    session = who;
    usage = { cards_used: 100, cards_limit: 100, unlimited };
    const { container } = renderDoc();

    chooseNotes(container);

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].get('upload_page')).toBe('docs');
  });

  it('uploads without Claude for a signed-out visitor who left it on earlier', async () => {
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    const { container } = renderDoc();

    chooseNotes(container);

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].get('claude-ai-flashcards')).toBe('false');
  });

  it('shows the monthly limit wall to a free account over the limit', async () => {
    session = free;
    usage = { cards_used: 100, cards_limit: 100, unlimited: false };
    const { container } = renderDoc();

    await waitFor(() =>
      expect(
        container.querySelector('[class*="dropZoneLimitWall"]')
      ).not.toBeNull()
    );
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
  });
});
