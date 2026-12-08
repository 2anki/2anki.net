import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../../../lib/i18n';
import UploadForm from './UploadForm';
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { clearPassToken } from '../../../../lib/anonymousPass';
import {
  getPendingUploadStore,
  resetPendingUploadStoreForTests,
} from '../../../../lib/upload/pendingUpload';
import { resetLastDeckStoreForTests } from '../../../../lib/upload/lastDeck';
import { giftHandoffState } from '../../../../lib/aiGift/giftHandoff';
import { UPLOAD_FILE_FREE_MAX_BYTES } from '../../../../lib/upload/uploadSizeLimits';

vi.mock('./helpers/sendUpload');
vi.mock('../../../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../../../lib/hooks/useUserLocals', () => ({
  useUserLocals: vi.fn(),
}));

vi.mock('../../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: vi.fn(() => ({
    startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
    getUploads: vi.fn().mockResolvedValue([]),
    getHeldDeck: vi.fn().mockResolvedValue(null),
    getCheckoutPrices: vi.fn().mockResolvedValue(null),
  })),
}));

vi.mock('../../../../lib/reportClientError', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../../lib/reportClientError')
  >()),
  reportClientError: vi.fn(),
}));

vi.mock('../../../../lib/hooks/useCardUsage', () => ({
  useCardUsage: vi.fn(() => null),
  CARD_USAGE_QUERY_KEY: ['cardUsage'],
}));

vi.mock('../../../../lib/hooks/usePassPrices', () => ({
  usePassPrices: () => ({ '24h': '$6', '7d': '$12', '120d': '$29' }),
}));

vi.mock('./dropWaitPlan', () => ({
  dropWaitDelays: vi.fn(() => []),
}));

const signedInFree = {
  user: { id: 1 },
  locals: { owner: 1, patreon: false, subscriber: false },
  features: {},
} as unknown as ReturnType<typeof useUserLocals>['data'];

const MB = 1024 * 1024;
const SLOW_LINE = 'Big exports take longer. Keep this tab open.';

function holdUploads() {
  const answers: Array<(response: unknown) => void> = [];
  const fetchMock = vi.fn((url: string) =>
    url === '/api/upload/file'
      ? new Promise((resolve) => answers.push(resolve))
      : Promise.resolve(new Response(null, { status: 204 }))
  );
  vi.stubGlobal('fetch', fetchMock);
  return {
    fetchMock,
    answer: async (response: unknown) => {
      await act(async () => {
        answers[0](response);
      });
    },
  };
}

const uploadsSent = (fetchMock: Mock) =>
  fetchMock.mock.calls.filter(([url]) => url === '/api/upload/file');

function refusal() {
  return new Response(
    JSON.stringify({
      code: 'unknown',
      message: 'This file has no text we can read.',
    }),
    { status: 400, headers: { 'Content-Type': 'application/json' } }
  );
}

function renderForm(
  initialEntries?: Parameters<typeof MemoryRouter>[0]['initialEntries']
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <MemoryRouter initialEntries={initialEntries}>
      <QueryClientProvider client={queryClient}>
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      </QueryClientProvider>
    </MemoryRouter>
  );
  const input = view.container.querySelector(
    'input[type="file"]'
  ) as HTMLInputElement;
  Object.defineProperty(input, 'files', {
    value: null,
    writable: true,
    configurable: true,
  });
  input.removeAttribute('required');
  return view;
}

function fileOfSize(name: string, bytes: number): File {
  return new File([new Uint8Array(bytes)], name, {
    type: 'application/pdf',
  });
}

function fileClaimingSize(name: string, bytes: number): File {
  const file = new File(['x'], name, { type: 'application/pdf' });
  Object.defineProperty(file, 'size', { value: bytes });
  return file;
}

function signedInFreeWithAccountRead(refetch: Mock) {
  vi.mocked(useUserLocals).mockReturnValue({
    data: signedInFree,
    isLoading: false,
    error: null,
    isError: false,
    refetch,
  } as unknown as ReturnType<typeof useUserLocals>);
}

async function saveUnfinishedUpload(file: File) {
  await getPendingUploadStore().save({
    files: [file],
    filename: file.name,
    sizeBytes: file.size,
    submittedAt: Date.now(),
    recoveryToken: null,
    ownerId: 1,
    aiFlag: null,
  });
}

async function dropFiles(files: File[]) {
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: { items: [], files },
  });
  await act(async () => {
    document.body.dispatchEvent(event);
  });
}

async function startConverting(files: File[]) {
  const server = holdUploads();
  const view = renderForm();
  await dropFiles(files);
  await waitFor(() => expect(uploadsSent(server.fetchMock)).toHaveLength(1));
  return { ...view, server };
}

const fileLine = (container: HTMLElement) =>
  container.querySelector('[data-testid="converting-file-line"]');

const liveRegion = (container: HTMLElement) =>
  container.querySelector('output[aria-live="polite"]');

beforeEach(() => {
  resetPendingUploadStoreForTests();
  resetLastDeckStoreForTests();
  globalThis.localStorage.clear();
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:deck');
  vi.mocked(useUserLocals).mockReturnValue({
    data: signedInFree,
    isLoading: false,
    error: null,
    isError: false,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useUserLocals>);
});

afterEach(async () => {
  clearPassToken();
  vi.unstubAllGlobals();
  await i18n.changeLanguage('en');
});

describe('UploadForm while converting', () => {
  it('shows the name and size of the file being converted', async () => {
    const { container } = await startConverting([
      fileOfSize('lecture.pdf', 2.5 * MB),
    ]);

    expect(fileLine(container)?.textContent).toBe('lecture.pdf · 2.5 MB');
    expect(screen.getByText('Making your deck')).toBeInTheDocument();
  });

  it('shows the file count and the total size for several files', async () => {
    const { container } = await startConverting([
      fileOfSize('week1.pdf', 1 * MB),
      fileOfSize('week2.pdf', 2 * MB),
      fileOfSize('week3.pdf', 0.5 * MB),
    ]);

    expect(fileLine(container)?.textContent).toBe('3 files · 3.5 MB');
  });

  it.each([1, 200, 511])(
    'shows a %i byte file as 1 KB, not 0 KB',
    async (bytes) => {
      const { container } = await startConverting([
        fileOfSize('notes.txt', bytes),
      ]);

      expect(fileLine(container)?.textContent).toBe('notes.txt · 1 KB');
    }
  );

  it('names a file resumed after sign-in, which never went through the file input', async () => {
    const server = holdUploads();
    await saveUnfinishedUpload(fileOfSize('biochem.pdf', 2.5 * MB));
    const { container } = renderForm();

    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(uploadsSent(server.fetchMock)).toHaveLength(1));

    expect(fileLine(container)?.textContent).toBe('biochem.pdf · 2.5 MB');
  });

  it('names the files the gift card hands over, which never went through the file input', async () => {
    const server = holdUploads();
    const { container } = renderForm([
      {
        pathname: '/upload',
        state: giftHandoffState({
          files: [fileOfSize('lecture.pdf', 300 * 1024)],
          claude: true,
        }),
      },
    ]);

    await waitFor(() => expect(uploadsSent(server.fetchMock)).toHaveLength(1));

    expect(fileLine(container)?.textContent).toBe('lecture.pdf · 300 KB');
  });

  it('names a file over the free size while the account is read again', async () => {
    signedInFreeWithAccountRead(vi.fn(() => new Promise(() => {})));
    holdUploads();
    const { container } = renderForm();

    await dropFiles([
      fileClaimingSize('scans.pdf', UPLOAD_FILE_FREE_MAX_BYTES + 5 * MB),
    ]);

    expect(fileLine(container)?.textContent).toBe('scans.pdf · 105.0 MB');
  });

  it('counts several files in the page language', async () => {
    await i18n.changeLanguage('de');
    const { container } = await startConverting([
      fileOfSize('woche1.pdf', 300 * 1024),
      fileOfSize('woche2.pdf', 300 * 1024),
    ]);

    expect(fileLine(container)?.textContent).toBe('2 Dateien · 600 KB');
  });

  it('says big exports take longer only after the slow threshold, and announces it once', async () => {
    const { container } = await startConverting([
      fileOfSize('export.pdf', 40 * MB),
    ]);
    const output = liveRegion(container)!;
    const announced: string[] = [];
    const observer = new MutationObserver(() => {
      announced.push(output.textContent ?? '');
    });
    observer.observe(output, {
      childList: true,
      characterData: true,
      subtree: true,
    });

    expect(screen.queryByText(SLOW_LINE)).toBeNull();
    expect(output.textContent).toBe('Converting your file.');

    expect(
      await screen.findByText(SLOW_LINE, { selector: 'p' }, { timeout: 3000 })
    ).toBeInTheDocument();
    expect(output.textContent).toBe(SLOW_LINE);
    expect(screen.getByText(SLOW_LINE, { selector: 'p' })).not.toHaveAttribute(
      'role'
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    observer.disconnect();
    expect(announced.filter((text) => text === SLOW_LINE)).toHaveLength(1);
    expect(screen.getAllByText(SLOW_LINE)).toHaveLength(2);
  });

  it('starts the next converting screen without the slow line after a slow run that failed', async () => {
    signedInFreeWithAccountRead(vi.fn(() => new Promise(() => {})));
    const { container, server } = await startConverting([
      fileOfSize('export.pdf', 1 * MB),
    ]);
    await screen.findByText(SLOW_LINE, { selector: 'p' }, { timeout: 3000 });
    await server.answer(refusal());
    await screen.findByText("We couldn't make this deck");

    await dropFiles([
      fileClaimingSize('scans.pdf', UPLOAD_FILE_FREE_MAX_BYTES + 5 * MB),
    ]);

    expect(fileLine(container)?.textContent).toBe('scans.pdf · 105.0 MB');
    expect(screen.queryByText(SLOW_LINE)).toBeNull();
    expect(liveRegion(container)?.textContent).toBe('Converting your file.');
  });
});

describe('UploadForm after a refusal', () => {
  it('titles the error with what failed and keeps the reason, status link and retry', async () => {
    const { server } = await startConverting([
      fileOfSize('lecture.pdf', 1 * MB),
    ]);
    await server.answer(refusal());

    expect(
      await screen.findByText("We couldn't make this deck")
    ).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong')).toBeNull();
    expect(
      screen.getByText(/This file has no text we can read\./)
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /status/i })).toHaveAttribute(
      'href',
      '/status'
    );
    expect(
      screen.getByRole('button', { name: 'Try again' })
    ).toBeInTheDocument();
  });

  it('offers the chat in the page language with no English left over', async () => {
    vi.mocked(useUserLocals).mockReturnValue({
      data: {
        user: { id: 1 },
        locals: { owner: 1, patreon: false, subscriber: true },
        features: {},
      },
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    await i18n.changeLanguage('de');
    const { container, server } = await startConverting([
      fileOfSize('vorlesung.pdf', 1 * MB),
    ]);
    await server.answer(refusal());

    expect(
      await screen.findByText('Wir konnten diesen Stapel nicht erstellen')
    ).toBeInTheDocument();
    const toggle = container.querySelector(
      'button[aria-controls="error-state-chat-panel"]'
    )!;
    expect(toggle.textContent).toContain('Lieber im Chat besprechen');

    fireEvent.click(toggle);

    expect(toggle.textContent).toContain('Chat ausblenden');
    const panel = screen.getByRole('region', {
      name: 'Mit Claude über vorlesung.pdf sprechen',
    });
    expect(panel.querySelector('p')?.textContent).toBe('Zu vorlesung.pdf');
    expect(panel.querySelector('textarea')?.value).toBe(
      'Ich wollte vorlesung.pdf konvertieren und komme nicht weiter. Was kann ich tun?'
    );
    const visible = container.textContent ?? '';
    for (const english of [
      'Talk it through instead',
      'Hide chat',
      'About vorlesung.pdf',
      "We couldn't make this deck",
    ]) {
      expect(visible).not.toContain(english);
    }
    expect(container.innerHTML).not.toContain('Talk to Claude about');
    expect(container.innerHTML).not.toContain('I tried to convert');
  });
});
