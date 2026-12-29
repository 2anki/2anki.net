import {
  act,
  render,
  screen,
  waitFor,
  fireEvent,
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

import UploadForm from './UploadForm';
import { track } from '../../../../lib/analytics/track';
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { mockDevice } from '../../../../test/mockDevice';
import { clearPassToken, storePassToken } from '../../../../lib/anonymousPass';
import { resetPendingUploadStoreForTests } from '../../../../lib/upload/pendingUpload';
import { resetLastDeckStoreForTests } from '../../../../lib/upload/lastDeck';
import {
  PDF_UNLOCK_MAX_BYTES,
  UPLOAD_FILE_FREE_MAX_BYTES,
  UPLOAD_FILE_PAYING_MAX_BYTES,
} from '../../../../lib/upload/uploadSizeLimits';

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

type Locals = ReturnType<typeof useUserLocals>['data'];

const signedInFree = {
  user: { id: 1 },
  locals: { owner: 1, patreon: false, subscriber: false },
  features: {},
} as unknown as Locals;

const signedOut = {
  user: null,
  locals: { owner: 0, patreon: false, subscriber: false },
  features: {},
} as unknown as Locals;

const paying = {
  user: { id: 7 },
  locals: { owner: 7, patreon: false, subscriber: true },
  features: {},
} as unknown as Locals;

const freshRead = (data: Locals) => ({ status: 'success', data });

function setLocals(
  data: Locals,
  state: { isLoading?: boolean; isError?: boolean; refetch?: Mock } = {}
): Mock {
  const refetch = state.refetch ?? vi.fn().mockResolvedValue(freshRead(data));
  vi.mocked(useUserLocals).mockReturnValue({
    data,
    isLoading: state.isLoading ?? false,
    error: null,
    isError: state.isError ?? false,
    refetch,
  } as unknown as ReturnType<typeof useUserLocals>);
  return refetch;
}

function controlledRead() {
  let answer: (value: unknown) => void = () => {};
  const refetch = vi.fn(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      })
  );
  return { refetch, answer: (value: unknown) => answer(value) };
}

function fileOfSize(name: string, size: number): File {
  const file = new File(['x'], name, { type: 'application/pdf' });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

function deckResponse() {
  return {
    redirected: false,
    status: 200,
    headers: new Headers({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="deck.apkg"',
      'X-Card-Count': '5',
    }),
    blob: () => Promise.resolve(new Blob(['fake'])),
  };
}

function stubServer(): Mock {
  const fetchMock = vi.fn((url: string) =>
    url === '/api/upload/file'
      ? Promise.resolve(deckResponse())
      : Promise.resolve(new Response(null, { status: 204 }))
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function stubTooLargeServer(uploadUrl = '/api/upload/file'): Mock {
  const fetchMock = vi.fn((url: string) =>
    url === uploadUrl
      ? Promise.resolve(
          new Response(
            JSON.stringify({ code: 'too_large', message: 'Upload failed.' }),
            { status: 413, headers: { 'Content-Type': 'application/json' } }
          )
        )
      : Promise.resolve(new Response(null, { status: 204 }))
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const TOO_LARGE_APP_LINE =
  'On iPhone or iPad? The 2anki app converts Markdown, PDF, and Notion exports on your device, with nothing to upload';

const uploadsSent = (fetchMock: Mock) =>
  fetchMock.mock.calls.filter(([url]) => url === '/api/upload/file');

function renderForm(
  initialEntries?: Parameters<typeof MemoryRouter>[0]['initialEntries']
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <QueryClientProvider client={queryClient}>
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

function fileInputOf(container: HTMLElement) {
  return container.querySelector('input[type="file"]') as HTMLInputElement;
}

async function pickAndSubmit(container: HTMLElement, files: File[]) {
  const input = fileInputOf(container);
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.removeAttribute('required');
  await act(async () => {
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

async function drop(container: HTMLElement, files: File[]) {
  const input = fileInputOf(container);
  Object.defineProperty(input, 'files', {
    value: null,
    writable: true,
    configurable: true,
  });
  input.removeAttribute('required');
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: { items: [], files },
  });
  await act(async () => {
    document.body.dispatchEvent(event);
  });
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

const OVER_FREE_TITLE = 'This file is over the 100 MB limit';

beforeEach(() => {
  resetPendingUploadStoreForTests();
  resetLastDeckStoreForTests();
  vi.mocked(track).mockClear();
  globalThis.localStorage.clear();
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:deck');
});

afterEach(() => {
  clearPassToken();
  vi.unstubAllGlobals();
});

describe('UploadForm refuses a file over the upload limit before sending it', () => {
  it('does not send a file one byte over the free limit when a fresh account read still says free', async () => {
    const refetch = setLocals(signedInFree);
    const fetchMock = stubServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [
      fileOfSize('lecture.pdf', UPLOAD_FILE_FREE_MAX_BYTES + 1),
    ]);

    expect(
      await screen.findByText(OVER_FREE_TITLE, { selector: 'p' })
    ).toBeInTheDocument();
    expect(screen.getByText(/lecture\.pdf/)).toBeInTheDocument();
    await settle();
    expect(uploadsSent(fetchMock)).toEqual([]);
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('announces the title the wall shows when it refuses the file', async () => {
    setLocals(signedInFree);
    stubServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [
      fileOfSize('lecture.pdf', UPLOAD_FILE_FREE_MAX_BYTES + 1),
    ]);
    await screen.findByText(OVER_FREE_TITLE, { selector: 'p' });

    expect({
      title: container.querySelector('[class*="limitTitle"]')?.textContent,
      announced: container.querySelector('output[aria-live="polite"]')
        ?.textContent,
    }).toEqual({ title: OVER_FREE_TITLE, announced: OVER_FREE_TITLE });
  });

  it('sends a file exactly at the free limit without reading the account again', async () => {
    const refetch = setLocals(signedInFree);
    const fetchMock = stubServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [
      fileOfSize('lecture.pdf', UPLOAD_FILE_FREE_MAX_BYTES),
    ]);

    await waitFor(() => expect(uploadsSent(fetchMock)).toHaveLength(1));
    expect(screen.queryByText(OVER_FREE_TITLE)).toBeNull();
    expect(refetch).not.toHaveBeenCalled();
  });

  it('tells a signed-out visitor the limit without sending the file', async () => {
    setLocals(signedOut);
    const fetchMock = stubServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [
      fileOfSize('lecture.pdf', UPLOAD_FILE_FREE_MAX_BYTES + 1),
    ]);

    expect(
      await screen.findByText(OVER_FREE_TITLE, { selector: 'p' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Or create an account and upgrade for uploads up to about 10 GB\./
      )
    ).toBeInTheDocument();
    await settle();
    expect(uploadsSent(fetchMock)).toEqual([]);
  });

  it('refuses a whole drop when one of its files is over the limit, naming that file', async () => {
    setLocals(signedInFree);
    const fetchMock = stubServer();
    const { container } = renderForm();

    await drop(container, [
      fileOfSize('notes.pdf', 1024),
      fileOfSize('scans.pdf', UPLOAD_FILE_FREE_MAX_BYTES + 1),
    ]);

    expect(
      await screen.findByText(OVER_FREE_TITLE, { selector: 'p' })
    ).toBeInTheDocument();
    expect(screen.getByText(/scans\.pdf/)).toBeInTheDocument();
    expect(screen.queryByText(/notes\.pdf/)).toBeNull();
    await settle();
    expect(uploadsSent(fetchMock)).toEqual([]);
  });

  it('sends a drop whose files are all within the limit', async () => {
    setLocals(signedInFree);
    const fetchMock = stubServer();
    const { container } = renderForm();

    await drop(container, [
      fileOfSize('notes.pdf', 1024),
      fileOfSize('scans.pdf', UPLOAD_FILE_FREE_MAX_BYTES),
    ]);

    await waitFor(() => expect(uploadsSent(fetchMock)).toHaveLength(1));
  });

  it('does not send a zip handed over from Print or CSV when it is over the limit', async () => {
    setLocals(signedInFree);
    const fetchMock = stubServer();
    const notes = fileOfSize('notes.zip', UPLOAD_FILE_FREE_MAX_BYTES + 1);

    renderForm([{ pathname: '/upload', state: { handoffFile: notes } }]);

    expect(
      await screen.findByText(OVER_FREE_TITLE, { selector: 'p' })
    ).toBeInTheDocument();
    await settle();
    expect(uploadsSent(fetchMock)).toEqual([]);
  });

  it('records no upload as submitted or failed when it refuses the file', async () => {
    setLocals(signedInFree);
    stubServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [
      fileOfSize('lecture.pdf', UPLOAD_FILE_FREE_MAX_BYTES + 1),
    ]);
    await screen.findByText(OVER_FREE_TITLE, { selector: 'p' });

    const names = vi.mocked(track).mock.calls.map(([name]) => name);
    expect(names).not.toContain('upload_submitted');
    expect(names).not.toContain('upload_failed');
  });

  it.each([
    ['a paying account', () => setLocals(paying)],
    [
      'a signed-out pass holder',
      () => {
        storePassToken('cs_pass');
        setLocals(signedOut);
      },
    ],
    [
      'a page still reading the account',
      () => setLocals(undefined, { isLoading: true }),
    ],
    [
      'a page whose account read failed',
      () => setLocals(undefined, { isError: true }),
    ],
  ])('sends a file over the free limit for %s', async (_who, arrange) => {
    arrange();
    const fetchMock = stubServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [
      fileOfSize('lecture.pdf', UPLOAD_FILE_FREE_MAX_BYTES + 1),
    ]);

    await waitFor(() => expect(uploadsSent(fetchMock)).toHaveLength(1));
  });

  it('does not send a file over the paid limit and shows the too-large copy', async () => {
    setLocals(paying);
    const fetchMock = stubServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [
      fileOfSize('archive.zip', UPLOAD_FILE_PAYING_MAX_BYTES + 1),
    ]);

    expect(
      await screen.findByText(/This file is too large to convert in one go\./)
    ).toBeInTheDocument();
    await settle();
    expect(uploadsSent(fetchMock)).toEqual([]);
  });

  it('points an iPhone visitor at the app beside the too-large copy', async () => {
    const restoreDevice = mockDevice('iphone');
    try {
      setLocals(paying);
      stubServer();
      const { container } = renderForm();

      await pickAndSubmit(container, [
        fileOfSize('archive.zip', UPLOAD_FILE_PAYING_MAX_BYTES + 1),
      ]);

      const link = await screen.findByRole('link', {
        name: TOO_LARGE_APP_LINE,
      });
      expect(link).toHaveAttribute('href', '/app/');
      fireEvent.click(link);
      expect(track).toHaveBeenCalledWith('home_native_app_link_clicked', {
        placement: 'upload_too_large',
      });
      await settle();
    } finally {
      restoreDevice();
    }
  });

  it.each([
    ['a signed-in free account', signedInFree],
    ['a signed-out visitor', signedOut],
  ])(
    'keeps the app line off the free limit wall on an iPhone for %s',
    async (_label, locals) => {
      const restoreDevice = mockDevice('iphone');
      try {
        setLocals(locals);
        stubServer();
        const { container } = renderForm();

        await pickAndSubmit(container, [
          fileOfSize('lecture.pdf', UPLOAD_FILE_FREE_MAX_BYTES + 1),
        ]);

        expect(
          await screen.findByText(OVER_FREE_TITLE, { selector: 'p' })
        ).toBeInTheDocument();
        expect(screen.queryByText(/On iPhone or iPad\?/)).toBeNull();
        await settle();
      } finally {
        restoreDevice();
      }
    }
  );

  it.each([
    ['a signed-in free account', signedInFree],
    ['a signed-out visitor', signedOut],
  ])(
    'points an iPhone visitor at the app for a file over the paid limit from %s',
    async (_label, locals) => {
      const restoreDevice = mockDevice('iphone');
      try {
        setLocals(locals);
        const fetchMock = stubServer();
        const { container } = renderForm();

        await pickAndSubmit(container, [
          fileOfSize('archive.zip', UPLOAD_FILE_PAYING_MAX_BYTES + 1),
        ]);

        expect(
          await screen.findByRole('link', { name: TOO_LARGE_APP_LINE })
        ).toHaveAttribute('href', '/app/');
        await settle();
        expect(uploadsSent(fetchMock)).toEqual([]);
      } finally {
        restoreDevice();
      }
    }
  );

  it.each([
    ['a signed-out visitor', signedOut],
    ['a signed-in free account', signedInFree],
    ['a paying account', paying],
  ])(
    'points an iPhone visitor at the app when the server says the file is too large for %s',
    async (_label, locals) => {
      const restoreDevice = mockDevice('iphone');
      try {
        setLocals(locals);
        const fetchMock = stubTooLargeServer();
        const { container } = renderForm();

        await pickAndSubmit(container, [fileOfSize('notes.pdf', 1024)]);

        expect(
          await screen.findByRole('link', { name: TOO_LARGE_APP_LINE })
        ).toHaveAttribute('href', '/app/');
        expect(uploadsSent(fetchMock)).toHaveLength(1);
        await settle();
      } finally {
        restoreDevice();
      }
    }
  );

  it('points an iPhone visitor at the app when a free file over the limit is sent after a failed account read and the server refuses it', async () => {
    const restoreDevice = mockDevice('iphone');
    try {
      setLocals(signedInFree, {
        refetch: vi
          .fn()
          .mockResolvedValue({ status: 'error', data: undefined }),
      });
      const fetchMock = stubTooLargeServer();
      const { container } = renderForm();

      await pickAndSubmit(container, [
        fileOfSize('lecture.pdf', UPLOAD_FILE_FREE_MAX_BYTES + 1),
      ]);

      expect(
        await screen.findByRole('link', { name: TOO_LARGE_APP_LINE })
      ).toHaveAttribute('href', '/app/');
      expect(uploadsSent(fetchMock)).toHaveLength(1);
      expect(screen.queryByText(OVER_FREE_TITLE)).toBeNull();
      await settle();
    } finally {
      restoreDevice();
    }
  });

  it('points an iPhone visitor at the app when the server says a Dropbox import is too large', async () => {
    const restoreDevice = mockDevice('iphone');
    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    const dropboxWindow = window as unknown as { Dropbox?: unknown };
    dropboxWindow.Dropbox = {
      choose: ({ success }: { success: (files: unknown[]) => void }) => {
        success([
          {
            id: 'id:1',
            name: 'pharm.pdf',
            bytes: 200,
            icon: 'page_white_acrobat',
            isDir: false,
            link: 'https://dl.dropboxusercontent.com/x/pharm.pdf',
            linkType: 'direct',
          },
        ]);
      },
    };
    try {
      setLocals(signedInFree);
      const fetchMock = stubTooLargeServer('/api/upload/dropbox');
      const { container } = renderForm();

      await act(async () => {
        (
          container.querySelector(
            'button[aria-label="Choose from Dropbox"]'
          ) as HTMLButtonElement
        ).click();
      });

      expect(
        await screen.findByRole('link', { name: TOO_LARGE_APP_LINE })
      ).toHaveAttribute('href', '/app/');
      expect(
        fetchMock.mock.calls.filter(([url]) => url === '/api/upload/dropbox')
      ).toHaveLength(1);
      await settle();
    } finally {
      delete dropboxWindow.Dropbox;
      process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
      restoreDevice();
    }
  });

  it('shows no app line beside the too-large copy on a Mac', async () => {
    const restoreDevice = mockDevice('mac');
    try {
      setLocals(paying);
      stubServer();
      const { container } = renderForm();

      await pickAndSubmit(container, [
        fileOfSize('archive.zip', UPLOAD_FILE_PAYING_MAX_BYTES + 1),
      ]);

      expect(
        await screen.findByText(/This file is too large to convert in one go\./)
      ).toBeInTheDocument();
      expect(screen.queryByText(/On iPhone or iPad\?/)).toBeNull();
      await settle();
    } finally {
      restoreDevice();
    }
  });
});

describe('UploadForm reads the account again before refusing a file over the free limit', () => {
  const MEGABYTE = 1024 * 1024;
  const fileOver = () => fileOfSize('lecture.pdf', 150 * MEGABYTE);

  function returnFromPassCheckout() {
    vi.stubGlobal('location', {
      search: '?from=pass&session_id=cs_test_paid',
      href: 'http://localhost/upload?from=pass&session_id=cs_test_paid',
      origin: 'http://localhost',
      pathname: '/upload',
    });
  }

  it.each([
    ['', () => {}],
    [' back from a pass checkout', returnFromPassCheckout],
  ])(
    'sends the file when the fresh read says paying%s',
    async (_where, arrange) => {
      arrange();
      const refetch = setLocals(signedInFree, {
        refetch: vi.fn().mockResolvedValue(freshRead(paying)),
      });
      const fetchMock = stubServer();
      const { container } = renderForm();

      await pickAndSubmit(container, [fileOver()]);

      await waitFor(() => expect(uploadsSent(fetchMock)).toHaveLength(1));
      expect(refetch).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(OVER_FREE_TITLE)).toBeNull();
    }
  );

  it('sends the file back from a pass checkout while the fresh read still says free', async () => {
    returnFromPassCheckout();
    setLocals(signedInFree);
    const fetchMock = stubServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [fileOver()]);

    await waitFor(() => expect(uploadsSent(fetchMock)).toHaveLength(1));
    expect(screen.queryByText(OVER_FREE_TITLE)).toBeNull();
  });

  it('sends the file when the fresh read fails', async () => {
    setLocals(signedInFree, {
      refetch: vi.fn().mockResolvedValue({ status: 'error', data: undefined }),
    });
    const fetchMock = stubServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [fileOver()]);

    await waitFor(() => expect(uploadsSent(fetchMock)).toHaveLength(1));
  });

  it('sends the file when a pass token was stored while the account was read', async () => {
    setLocals(signedInFree, {
      refetch: vi.fn(async () => {
        storePassToken('cs_bought_meanwhile');
        return freshRead(signedInFree);
      }),
    });
    const fetchMock = stubServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [fileOver()]);

    await waitFor(() => expect(uploadsSent(fetchMock)).toHaveLength(1));
  });

  it('shows the upload in progress while the account is read', async () => {
    setLocals(signedInFree, {
      refetch: vi.fn(() => new Promise(() => {})),
    });
    stubServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [fileOver()]);

    expect(
      container.querySelector('[data-testid="converting-file-line"]')
    ).not.toBeNull();
    expect(screen.queryByText(OVER_FREE_TITLE)).toBeNull();
  });

  describe('when the read does not answer in time', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('sends the file once the read cap passes', async () => {
      setLocals(signedInFree, {
        refetch: vi.fn(() => new Promise(() => {})),
      });
      const fetchMock = stubServer();
      const { container } = renderForm();

      await pickAndSubmit(container, [fileOver()]);
      expect(uploadsSent(fetchMock)).toEqual([]);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });

      expect(uploadsSent(fetchMock)).toHaveLength(1);
    });

    it('does not send the file again or show the wall when the account answers after the cap', async () => {
      const read = controlledRead();
      setLocals(signedInFree, { refetch: read.refetch });
      const fetchMock = stubServer();
      const { container } = renderForm();

      await pickAndSubmit(container, [fileOver()]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      await act(async () => {
        read.answer(freshRead(signedInFree));
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(uploadsSent(fetchMock)).toHaveLength(1);
      expect(screen.queryByText(OVER_FREE_TITLE)).toBeNull();
    });
  });

  it('sends the file back from a subscription checkout while the fresh read still says free', async () => {
    vi.stubGlobal('location', {
      search: '?checkout=success',
      href: 'http://localhost/upload?checkout=success',
      origin: 'http://localhost',
      pathname: '/upload',
    });
    setLocals(signedInFree);
    const fetchMock = stubServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [fileOver()]);

    await waitFor(() => expect(uploadsSent(fetchMock)).toHaveLength(1));
    expect(screen.queryByText(OVER_FREE_TITLE)).toBeNull();
  });

  describe('when something happens while the account is read', () => {
    const progressBar = (container: HTMLElement) =>
      container.querySelector('[data-testid="converting-file-line"]');

    it.each([
      ['a file it would take', () => fileOfSize('notes.pdf', 1024)],
      ['a file its checks turn away', () => fileOfSize('shortcut.lnk', 1024)],
    ])(
      'ignores a second drop of %s and shows the wall for the first file',
      async (_kind, secondFile) => {
        const read = controlledRead();
        setLocals(signedInFree, { refetch: read.refetch });
        const fetchMock = stubServer();
        const { container } = renderForm();

        await drop(container, [fileOver()]);
        await waitFor(() => expect(read.refetch).toHaveBeenCalledTimes(1));
        await drop(container, [secondFile()]);
        await act(async () => {
          read.answer(freshRead(signedInFree));
        });

        expect(
          await screen.findByText(OVER_FREE_TITLE, { selector: 'p' })
        ).toBeInTheDocument();
        expect(screen.getByText(/lecture\.pdf/)).toBeInTheDocument();
        expect(progressBar(container)).toBeNull();
        await settle();
        expect(uploadsSent(fetchMock)).toEqual([]);
        expect(read.refetch).toHaveBeenCalledTimes(1);
      }
    );

    it('sends only the first file when a second drop comes in and the read says paying', async () => {
      const read = controlledRead();
      setLocals(signedInFree, { refetch: read.refetch });
      const fetchMock = stubServer();
      const { container } = renderForm();

      await drop(container, [fileOver()]);
      await waitFor(() => expect(read.refetch).toHaveBeenCalledTimes(1));
      await drop(container, [fileOfSize('notes.pdf', 1024)]);
      await act(async () => {
        read.answer(freshRead(paying));
      });

      await waitFor(() => expect(uploadsSent(fetchMock)).toHaveLength(1));
      expect(vi.mocked(track)).toHaveBeenCalledWith(
        'upload_submitted',
        expect.objectContaining({ input_format: 'pdf' })
      );
    });

    it('ignores a folder dropped during the read and shows the wall for the first file', async () => {
      const read = controlledRead();
      setLocals(signedInFree, { refetch: read.refetch });
      const fetchMock = stubServer();
      const { container } = renderForm();

      class FakeDataTransfer {
        files: File[] = [];
        items = { add: (file: File) => this.files.push(file) };
      }
      vi.stubGlobal('DataTransfer', FakeDataTransfer);
      await drop(container, [fileOver()]);
      await waitFor(() => expect(read.refetch).toHaveBeenCalledTimes(1));
      const page = {
        isFile: true,
        isDirectory: false,
        name: 'notes.html',
        fullPath: '/notes/notes.html',
        file: (resolve: (file: File) => void) =>
          resolve(new File(['<p>Krebs</p>'], 'notes.html')),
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
      const folderDrop = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(folderDrop, 'dataTransfer', {
        value: { items: [{ webkitGetAsEntry: () => folder }], files: [] },
      });
      await act(async () => {
        document.body.dispatchEvent(folderDrop);
      });
      await act(async () => {
        read.answer(freshRead(signedInFree));
      });

      expect(
        await screen.findByText(OVER_FREE_TITLE, { selector: 'p' })
      ).toBeInTheDocument();
      expect(screen.getByText(/lecture\.pdf/)).toBeInTheDocument();
      expect(folderDrop.defaultPrevented).toBe(true);
      await settle();
      expect(uploadsSent(fetchMock)).toEqual([]);
      expect(vi.mocked(track)).not.toHaveBeenCalledWith(
        'folder_upload_packaged'
      );
    });

    it('sends nothing and logs no error when the page goes away during the read', async () => {
      const consoleError = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      const read = controlledRead();
      setLocals(signedInFree, { refetch: read.refetch });
      const fetchMock = stubServer();
      const { container, unmount } = renderForm();

      await pickAndSubmit(container, [fileOver()]);
      unmount();
      await act(async () => {
        read.answer(freshRead(paying));
      });
      await settle();

      expect(uploadsSent(fetchMock)).toEqual([]);
      expect(consoleError).not.toHaveBeenCalled();
      consoleError.mockRestore();
    });
  });
});

describe('UploadForm unlock of a locked PDF', () => {
  function stubLockedPdfServer(): Mock {
    const fetchMock = vi.fn((url: string) => {
      if (url === '/api/upload/file') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: 'needs_password',
              reason: 'missing_password',
            }),
            { status: 400, headers: { 'X-Upload-Owner': '7' } }
          )
        );
      }
      if (url === '/api/upload/retry-with-credential') {
        return Promise.resolve(deckResponse());
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  async function unlock() {
    fireEvent.change(await screen.findByLabelText('PDF password'), {
      target: { value: 'open-sesame' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    });
  }

  const unlocksSent = (fetchMock: Mock) =>
    fetchMock.mock.calls.filter(
      ([url]) => url === '/api/upload/retry-with-credential'
    );

  it('does not send a locked PDF over the unlock limit with its password', async () => {
    setLocals(paying);
    const fetchMock = stubLockedPdfServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [
      fileOfSize('locked.pdf', PDF_UNLOCK_MAX_BYTES + 1),
    ]);
    await unlock();

    expect(
      await screen.findByText(/This file is too large to convert in one go\./)
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('PDF password')).toBeNull();
    await settle();
    expect(unlocksSent(fetchMock)).toEqual([]);
  });

  it('points an iPhone visitor at the app for a locked PDF over the unlock limit', async () => {
    const restoreDevice = mockDevice('iphone');
    try {
      setLocals(paying);
      stubLockedPdfServer();
      const { container } = renderForm();

      await pickAndSubmit(container, [
        fileOfSize('locked.pdf', PDF_UNLOCK_MAX_BYTES + 1),
      ]);
      await unlock();

      expect(
        await screen.findByRole('link', { name: TOO_LARGE_APP_LINE })
      ).toHaveAttribute('href', '/app/');
      await settle();
    } finally {
      restoreDevice();
    }
  });

  it('sends a locked PDF exactly at the unlock limit with its password', async () => {
    setLocals(paying);
    const fetchMock = stubLockedPdfServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [
      fileOfSize('locked.pdf', PDF_UNLOCK_MAX_BYTES),
    ]);
    await unlock();

    await waitFor(() => expect(unlocksSent(fetchMock)).toHaveLength(1));
  });
});

describe('UploadForm gives a next step that fits the oversized file', () => {
  const PDF_STEP = 'Split the PDF into smaller parts and upload each one.';
  const ZIP_STEP =
    'Export fewer pages from Notion at a time, or split the files across smaller ZIPs.';
  const OFFICE_STEP =
    'Compress the pictures in it, save a copy, and upload that.';
  const GENERIC_STEP =
    'Split it into smaller files and convert each one separately.';
  const UPGRADE_USER = 'Or upgrade for uploads up to about 10 GB.';
  const UPGRADE_ANON =
    'Or create an account and upgrade for uploads up to about 10 GB.';

  const wallDescription = (container: HTMLElement) =>
    container.querySelector('[class*="limitDescription"]')?.textContent;

  function stubServerAnswer(status: number, body: object): Mock {
    const fetchMock = vi.fn((url: string) =>
      url === '/api/upload/file'
        ? Promise.resolve(
            new Response(JSON.stringify(body), {
              status,
              headers: { 'Content-Type': 'application/json' },
            })
          )
        : Promise.resolve(new Response(null, { status: 204 }))
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it.each([
    ['Export-1234.zip', ZIP_STEP],
    ['lecture.pdf', PDF_STEP],
    ['notes.docx', OFFICE_STEP],
    ['slides.pptx', OFFICE_STEP],
    ['page.html', GENERIC_STEP],
  ])(
    'tells a signed-in free user over the free limit with %s what to do',
    async (name, step) => {
      setLocals(signedInFree);
      stubServer();
      const { container } = renderForm();

      await pickAndSubmit(container, [
        fileOfSize(name, UPLOAD_FILE_FREE_MAX_BYTES + 1),
      ]);
      await screen.findByText(OVER_FREE_TITLE, { selector: 'p' });

      expect(wallDescription(container)).toBe(`${step} ${UPGRADE_USER}`);
    }
  );

  it('tells a signed-out visitor over the free limit what to do with a Notion export', async () => {
    setLocals(signedOut);
    stubServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [
      fileOfSize('Export-1234.zip', UPLOAD_FILE_FREE_MAX_BYTES + 1),
    ]);
    await screen.findByText(OVER_FREE_TITLE, { selector: 'p' });

    expect(wallDescription(container)).toBe(`${ZIP_STEP} ${UPGRADE_ANON}`);
  });

  it('names the step for the oversized file in a drop, not the first file', async () => {
    setLocals(signedInFree);
    stubServer();
    const { container } = renderForm();

    await drop(container, [
      fileOfSize('notes.docx', 1024),
      fileOfSize('scans.pdf', UPLOAD_FILE_FREE_MAX_BYTES + 1),
    ]);
    await screen.findByText(OVER_FREE_TITLE, { selector: 'p' });

    expect(wallDescription(container)).toBe(`${PDF_STEP} ${UPGRADE_USER}`);
  });

  it('tells a paying user over the paid limit with a Notion export what to do', async () => {
    setLocals(paying);
    stubServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [
      fileOfSize('Export-1234.zip', UPLOAD_FILE_PAYING_MAX_BYTES + 1),
    ]);

    expect(
      await screen.findByText(
        `This file is too large to convert in one go. ${ZIP_STEP}`
      )
    ).toBeInTheDocument();
  });

  it('names the step for the oversized file when a paying drop has a smaller file first', async () => {
    setLocals(paying);
    stubServer();
    const { container } = renderForm();

    await drop(container, [
      fileOfSize('notes.docx', 1024),
      fileOfSize('Export-1234.zip', UPLOAD_FILE_PAYING_MAX_BYTES + 1),
    ]);

    expect(
      await screen.findByText(
        `This file is too large to convert in one go. ${ZIP_STEP}`
      )
    ).toBeInTheDocument();
  });

  it('tells a free user what to do when the server refuses a PDF as too large', async () => {
    setLocals(signedInFree, {
      refetch: vi.fn().mockResolvedValue({ status: 'error', data: undefined }),
    });
    stubTooLargeServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [
      fileOfSize('lecture.pdf', UPLOAD_FILE_FREE_MAX_BYTES + 1),
    ]);

    expect(
      await screen.findByText(
        `This file is too large to convert in one go. ${PDF_STEP}`
      )
    ).toBeInTheDocument();
    await settle();
  });

  it('tells a paying user what to do with a locked PDF over the unlock limit', async () => {
    setLocals(paying);
    stubServerAnswer(400, {
      error: 'needs_password',
      reason: 'missing_password',
    });
    const { container } = renderForm();

    await pickAndSubmit(container, [
      fileOfSize('locked.pdf', PDF_UNLOCK_MAX_BYTES + 1),
    ]);
    fireEvent.change(await screen.findByLabelText('PDF password'), {
      target: { value: 'open-sesame' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    });

    expect(
      await screen.findByText(
        `This file is too large to convert in one go. ${PDF_STEP}`
      )
    ).toBeInTheDocument();
    await settle();
  });

  it.each([
    ['one picked ZIP', ['export.zip'], ZIP_STEP],
    ['two picked ZIPs', ['export.zip', 'notes.zip'], GENERIC_STEP],
  ])(
    'gives a refused Dropbox import of %s its own step, not the earlier local PDF one',
    async (_label, names, step) => {
      const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
      process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
      const dropboxWindow = window as unknown as { Dropbox?: unknown };
      dropboxWindow.Dropbox = {
        choose: ({ success }: { success: (files: unknown[]) => void }) => {
          success(
            names.map((name, index) => ({
              id: `id:${index}`,
              name,
              bytes: 200,
              icon: 'page_white_compressed',
              isDir: false,
              link: `https://dl.dropboxusercontent.com/x/${name}`,
              linkType: 'direct',
            }))
          );
        },
      };
      try {
        setLocals(signedInFree, {
          refetch: vi
            .fn()
            .mockResolvedValue({ status: 'error', data: undefined }),
        });
        const fetchMock = vi.fn((url: string) =>
          url === '/api/upload/file' || url === '/api/upload/dropbox'
            ? Promise.resolve(
                new Response(
                  JSON.stringify({
                    code: 'too_large',
                    message: 'Upload failed.',
                  }),
                  {
                    status: 413,
                    headers: { 'Content-Type': 'application/json' },
                  }
                )
              )
            : Promise.resolve(new Response(null, { status: 204 }))
        );
        vi.stubGlobal('fetch', fetchMock);
        const { container } = renderForm();

        await pickAndSubmit(container, [
          fileOfSize('lecture.pdf', UPLOAD_FILE_FREE_MAX_BYTES + 1),
        ]);
        await screen.findByText(
          `This file is too large to convert in one go. ${PDF_STEP}`
        );
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        });
        await act(async () => {
          (
            container.querySelector(
              'button[aria-label="Choose from Dropbox"]'
            ) as HTMLButtonElement
          ).click();
        });

        expect(
          await screen.findByText(
            `This file is too large to convert in one go. ${step}`
          )
        ).toBeInTheDocument();
        await settle();
      } finally {
        delete dropboxWindow.Dropbox;
        process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
      }
    }
  );

  it.each([
    [
      'names the cap the server sent',
      { cap: 21 },
      "That's more than 21 files for one upload.",
    ],
    [
      'keeps a title without a number when no cap came',
      {},
      "That's more files than one upload takes.",
    ],
  ])(
    'tells a user who sent too many files to put them in one ZIP: %s',
    async (_label, extra, title) => {
      setLocals(signedInFree);
      stubServerAnswer(400, {
        code: 'too_many_files',
        message:
          'Upload failed — that’s more than 21 files at once. Send them in smaller batches.',
        ...extra,
      });
      const { container } = renderForm();

      await pickAndSubmit(container, [fileOfSize('notes.pdf', 1024)]);

      expect(
        await screen.findByText(
          `${title} Put them in one ZIP and upload that, or send them in smaller batches.`
        )
      ).toBeInTheDocument();
    }
  );

  it.each([
    [
      'Export-1234.zip',
      'This upload is too large to process — it decompresses to over 4.0 GB. Split it into smaller uploads and try again.',
    ],
    [
      'grades.xlsx',
      'This upload is too large to process — it decompresses to over 0.5 GB. Split it into smaller uploads and try again.',
    ],
  ])(
    'tells a user whose %s unpacks past the limit what to do',
    async (name, message) => {
      setLocals(signedInFree);
      stubServerAnswer(400, { code: 'zip_too_large', message });
      const { container } = renderForm();

      await pickAndSubmit(container, [fileOfSize(name, 1024)]);

      expect(
        await screen.findByText(
          'This upload is too large to process. Split it into smaller uploads and try again.'
        )
      ).toBeInTheDocument();
      expect(container.textContent).not.toContain('decompresses');
    }
  );

  it.each(['notes.docx', 'slides.pptx', 'lecture.pdf'])(
    'keeps the generic step when %s ran out of memory or was too long to read',
    async (name) => {
      setLocals(signedInFree);
      stubServerAnswer(400, {
        code: 'too_large',
        message:
          'This file is too large to convert in one go. Split it into smaller files and convert each one separately.',
      });
      const { container } = renderForm();

      await pickAndSubmit(container, [fileOfSize(name, 1024)]);

      expect(
        await screen.findByText(
          `This file is too large to convert in one go. ${GENERIC_STEP}`
        )
      ).toBeInTheDocument();
    }
  );

  it('drops the oversized-file step when the next refusal is about memory, not size', async () => {
    setLocals(signedInFree, {
      refetch: vi.fn().mockResolvedValue({ status: 'error', data: undefined }),
    });
    stubTooLargeServer();
    const { container } = renderForm();

    await pickAndSubmit(container, [
      fileOfSize('lecture.pdf', UPLOAD_FILE_FREE_MAX_BYTES + 1),
    ]);
    await screen.findByText(
      `This file is too large to convert in one go. ${PDF_STEP}`
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    stubServerAnswer(400, {
      code: 'too_large',
      message:
        'This file is too large to convert in one go. Split it into smaller files and convert each one separately.',
    });
    await pickAndSubmit(container, [fileOfSize('notes.docx', 1024)]);

    expect(
      await screen.findByText(
        `This file is too large to convert in one go. ${GENERIC_STEP}`
      )
    ).toBeInTheDocument();
    await settle();
  });

  function stubFileSizeWallRedirect(): Mock {
    const fetchMock = vi.fn((url: string) =>
      url === '/api/upload/file' || url === '/api/upload/dropbox'
        ? Promise.resolve({
            redirected: true,
            url: 'http://localhost/limit?kind=file_size',
            status: 200,
            headers: new Headers({}),
            blob: () => Promise.resolve(new Blob([])),
          })
        : Promise.resolve(new Response(null, { status: 204 }))
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  async function pickFromDropbox(
    container: HTMLElement,
    picks: Array<[string, number]>
  ): Promise<void> {
    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    const dropboxWindow = window as unknown as { Dropbox?: unknown };
    dropboxWindow.Dropbox = {
      choose: ({ success }: { success: (files: unknown[]) => void }) => {
        success(
          picks.map(([name, bytes], index) => ({
            id: `id:${index}`,
            name,
            bytes,
            icon: 'page_white',
            isDir: false,
            link: `https://dl.dropboxusercontent.com/x/${name}`,
            linkType: 'direct',
          }))
        );
      },
    };
    try {
      await act(async () => {
        (
          container.querySelector(
            'button[aria-label="Choose from Dropbox"]'
          ) as HTMLButtonElement
        ).click();
      });
    } finally {
      delete dropboxWindow.Dropbox;
      process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
    }
  }

  it('gives the generic step, not the first file one, when a free Dropbox pick over the total limit hits the wall', async () => {
    setLocals(signedInFree);
    stubFileSizeWallRedirect();
    const { container } = renderForm();
    await pickFromDropbox(container, [
      ['lecture.pdf', 2 * 1024 * 1024],
      ['Export-1234.zip', 150 * 1024 * 1024],
    ]);
    await screen.findByText(OVER_FREE_TITLE, { selector: 'p' });

    expect(wallDescription(container)).toBe(`${GENERIC_STEP} ${UPGRADE_USER}`);
    expect(wallDescription(container)).not.toContain(PDF_STEP);
    await settle();
  });

  it('names the Notion export step when a single Dropbox pick hits the server file size wall', async () => {
    setLocals(signedInFree);
    stubFileSizeWallRedirect();
    const { container } = renderForm();
    await pickFromDropbox(container, [['Export-1234.zip', 150 * 1024 * 1024]]);
    await screen.findByText(OVER_FREE_TITLE, { selector: 'p' });

    expect(wallDescription(container)).toBe(`${ZIP_STEP} ${UPGRADE_USER}`);
    await settle();
  });

  it('names the step for the largest file when the server sends a local drop to the file size wall', async () => {
    setLocals(signedInFree);
    stubFileSizeWallRedirect();
    const { container } = renderForm();
    await drop(container, [
      fileOfSize('lecture.pdf', 1024),
      fileOfSize('Export-1234.zip', 4096),
    ]);
    await screen.findByText(OVER_FREE_TITLE, { selector: 'p' });

    expect(wallDescription(container)).toBe(`${ZIP_STEP} ${UPGRADE_USER}`);
    await settle();
  });
});
