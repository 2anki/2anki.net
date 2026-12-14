import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import UploadForm from './UploadForm';
import { resetPendingUploadStoreForTests } from '../../../../lib/upload/pendingUpload';
import { resetLastDeckStoreForTests } from '../../../../lib/upload/lastDeck';
import { resetLastDeckMoveForTests } from '../../../../lib/backend/getUserLocals';
import { giftHandoffState } from '../../../../lib/aiGift/giftHandoff';
import { HANDOFF_FILE_STATE_KEY } from '../../../../lib/deckUpload/deckUploadAnswer';

vi.mock('./helpers/sendUpload');
vi.mock('../../../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: vi.fn(() => ({
    baseURL: '/api/',
    startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
    getUploads: vi.fn().mockResolvedValue([]),
    getHeldDeck: vi.fn().mockResolvedValue(null),
    getCheckoutPrices: vi.fn().mockResolvedValue(null),
    claimRecoveryDeck: vi.fn().mockResolvedValue(404),
  })),
}));

vi.mock('../../../../lib/reportClientError', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../../lib/reportClientError')
  >()),
  reportClientError: vi.fn(),
}));

vi.mock('../../../../lib/hooks/usePassPrices', () => ({
  usePassPrices: () => ({ '24h': '$6', '7d': '$12', '120d': '$29' }),
}));

vi.mock('./dropWaitPlan', () => ({
  dropWaitDelays: vi.fn(() => []),
}));

const session = {
  locals: {
    owner: 7,
    patreon: false,
    subscriber: false,
    subscriptionInfo: { active: false, email: '', linked_email: '' },
  },
  linked_email: '',
  user: { id: 7, patreon: false },
  features: {},
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const sent: FormData[] = [];
let dropConnectionOnce = false;

class FakeDataTransfer {
  files: File[] = [];
  items = { add: (file: File) => this.files.push(file) };
}

function renderForm(pathname: string, state: unknown = null) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <MemoryRouter initialEntries={[{ pathname, state }]}>
      <QueryClientProvider client={queryClient}>
        <UploadForm setErrorMessage={vi.fn()} />
      </QueryClientProvider>
    </MemoryRouter>
  );
  const input = view.container.querySelector('#pakker') as HTMLInputElement;
  Object.defineProperty(input, 'files', {
    value: null,
    writable: true,
    configurable: true,
  });
  input.removeAttribute('required');
  return { ...view, input };
}

function notes(name = 'notes.txt') {
  return new File(['Some notes about cells'], name, { type: 'text/plain' });
}

function chooseFile(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, 'files', {
    value: [file],
    configurable: true,
    writable: true,
  });
  fireEvent.change(input);
}

async function dropOnPage(dataTransfer: { items: unknown[]; files: File[] }) {
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  await act(async () => {
    document.body.dispatchEvent(event);
  });
}

function folderOf(file: File) {
  const page = {
    isFile: true,
    isDirectory: false,
    name: file.name,
    fullPath: `/notes/${file.name}`,
    file: (resolve: (f: File) => void) => resolve(file),
  };
  const folder = {
    isFile: false,
    isDirectory: true,
    name: 'notes',
    fullPath: '/notes',
    createReader: () => {
      const batches: unknown[][] = [[page], []];
      return {
        readEntries: (resolve: (batch: unknown[]) => void) =>
          resolve(batches.shift() ?? []),
      };
    },
  };
  return { items: [{ webkitGetAsEntry: () => folder }], files: [] };
}

async function accountRead() {
  await waitFor(() =>
    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledWith(
      expect.stringContaining('users/debug/locals'),
      expect.anything()
    )
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const entryOf = (form: FormData | undefined) => ({
  upload_page: form?.get('upload_page'),
  file_input: form?.get('file_input'),
});

beforeEach(() => {
  resetPendingUploadStoreForTests();
  resetLastDeckStoreForTests();
  resetLastDeckMoveForTests();
  sent.length = 0;
  dropConnectionOnce = false;
  globalThis.localStorage.clear();
  vi.stubGlobal('DataTransfer', FakeDataTransfer);
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (url.includes('users/debug/locals')) {
        return Promise.resolve(jsonResponse(session));
      }
      if (url === '/api/users/usage') {
        return Promise.resolve(
          jsonResponse({ cards_used: 0, cards_limit: 100, unlimited: false })
        );
      }
      if (url === '/api/upload/file') {
        sent.push(init?.body as FormData);
        if (dropConnectionOnce) {
          dropConnectionOnce = false;
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return Promise.resolve(jsonResponse({ message: 'stop' }, 400));
      }
      return Promise.resolve(jsonResponse(null));
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('UploadForm tells the server where an upload started', () => {
  it.each([
    ['/', 'home'],
    ['/upload', 'upload'],
    ['/notion-to-anki', 'landing'],
    ['/answers/pdf-to-anki', 'answers'],
    ['/documentation/start-here/what-is-2anki/', 'docs'],
  ])(
    'sends a file chosen on %s as chosen on the %s page',
    async (pathname, page) => {
      const { input } = renderForm(pathname);

      chooseFile(input, notes());

      await waitFor(() => expect(sent).toHaveLength(1));
      expect(entryOf(sent[0])).toEqual({
        upload_page: page,
        file_input: 'choose',
      });
    }
  );

  it.each([
    ['/', 'home'],
    ['/upload', 'upload'],
  ])(
    'sends a file dropped on %s as dragged on the %s page',
    async (pathname, page) => {
      renderForm(pathname);

      await dropOnPage({ items: [], files: [notes()] });

      await waitFor(() => expect(sent).toHaveLength(1));
      expect(entryOf(sent[0])).toEqual({
        upload_page: page,
        file_input: 'drag',
      });
    }
  );

  it('sends a dropped folder as dragged', async () => {
    renderForm('/upload');

    await dropOnPage(folderOf(new File(['<p>Krebs</p>'], 'notes.html')));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(entryOf(sent[0])).toEqual({
      upload_page: 'upload',
      file_input: 'drag',
    });
  });

  it('sends a file chosen after an earlier drop as chosen', async () => {
    const { input } = renderForm('/upload');
    await dropOnPage({ items: [], files: [notes('first.txt')] });
    await waitFor(() => expect(sent).toHaveLength(1));

    chooseFile(input, notes('second.txt'));

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(entryOf(sent[1])).toEqual({
      upload_page: 'upload',
      file_input: 'choose',
    });
  });

  it('sends a file the upload card hands over with the page it was given on', async () => {
    renderForm(
      '/upload/',
      giftHandoffState({ files: [notes()], claude: null, from: 'home' })
    );

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(entryOf(sent[0])).toEqual({
      upload_page: 'home',
      file_input: 'handoff',
    });
  });

  it('sends a hand-off that names no page with the page that sent it', async () => {
    renderForm(
      '/upload/',
      giftHandoffState({ files: [notes()], claude: null })
    );

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(entryOf(sent[0])).toEqual({
      upload_page: 'upload',
      file_input: 'handoff',
    });
  });

  it('sends a file a deck tool hands over as handed over from a deck tool', async () => {
    renderForm('/upload/', { [HANDOFF_FILE_STATE_KEY]: notes('notes.zip') });

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(entryOf(sent[0])).toEqual({
      upload_page: 'deck_tool',
      file_input: 'handoff',
    });
  });

  it.each([
    ['chosen', 'choose'],
    ['dropped', 'drag'],
  ])(
    'sends no entry again when a %s file is retried after a dropped connection',
    async (_label, kind) => {
      dropConnectionOnce = true;
      const { input } = renderForm('/upload');
      await accountRead();
      if (kind === 'choose') {
        chooseFile(input, notes());
      } else {
        await dropOnPage({ items: [], files: [notes()] });
      }
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(entryOf(sent[0])).toEqual({
        upload_page: 'upload',
        file_input: kind,
      });

      fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

      await waitFor(() => expect(sent).toHaveLength(2));
      expect(entryOf(sent[1])).toEqual({
        upload_page: null,
        file_input: null,
      });
    }
  );
});
