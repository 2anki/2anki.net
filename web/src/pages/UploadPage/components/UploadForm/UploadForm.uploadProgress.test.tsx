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

import i18n from '../../../../lib/i18n';
import UploadForm from './UploadForm';
import { track } from '../../../../lib/analytics/track';
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { clearPassToken } from '../../../../lib/anonymousPass';
import {
  getPendingUploadStore,
  resetPendingUploadStoreForTests,
} from '../../../../lib/upload/pendingUpload';
import { resetLastDeckStoreForTests } from '../../../../lib/upload/lastDeck';
import { readUploadZoneActivity } from '../../../../lib/upload/uploadZoneActivity';
import type { SendUploadInit } from './helpers/sendUpload';

interface HeldSend {
  init: SendUploadInit;
  answer: (response: Response) => void;
}

const held = vi.hoisted(() => ({ sends: [] as HeldSend[] }));

vi.mock('./helpers/sendUpload', () => ({
  isUploadCancelled: (error: unknown) =>
    error instanceof DOMException && error.name === 'AbortError',
  sendUpload: (_url: string, init: SendUploadInit) =>
    new Promise<Response>((resolve, reject) => {
      init.signal?.addEventListener('abort', () =>
        reject(new DOMException('The upload was cancelled', 'AbortError'))
      );
      held.sends.push({ init, answer: resolve });
    }),
}));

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
const TOTAL = 10 * MB;

let clockAheadMs = 0;
const realNow = Date.now.bind(Date);

function passTime(ms: number) {
  clockAheadMs += ms;
}

function renderForm(sample = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} sample={sample} />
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

async function dropFile(name: string) {
  const file = new File([new Uint8Array(2 * MB)], name, {
    type: 'application/pdf',
  });
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: { items: [], files: [file] },
  });
  await act(async () => {
    document.body.dispatchEvent(event);
  });
}

async function startUpload(sample = false) {
  const view = renderForm(sample);
  await dropFile('lecture.pdf');
  await waitFor(() => expect(held.sends).toHaveLength(1));
  return { ...view, send: held.sends[0] };
}

function reportSent(send: HeldSend, sentBytes: number) {
  act(() => {
    send.init.onProgress?.({ sentBytes, totalBytes: TOTAL });
  });
}

// A megabyte, four seconds, then a second megabyte: 20% sent at a quarter of
// a megabyte per second.
async function sendSlowly(send: HeldSend) {
  reportSent(send, MB);
  passTime(4000);
  reportSent(send, 2 * MB);
  await screen.findByText('Uploading 20%', { selector: 'p' });
}

const progressLine = () => screen.getByTestId('upload-progress').textContent;

const liveRegion = (container: HTMLElement) =>
  container.querySelector('output[aria-live="polite"]');

beforeEach(() => {
  held.sends.length = 0;
  clockAheadMs = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockAheadMs);
  vi.mocked(track).mockClear();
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearPassToken();
  await i18n.changeLanguage('en');
});

describe('UploadForm while a slow upload is being sent', () => {
  it('keeps the usual making-your-deck line for an upload that sends at once', async () => {
    const { send } = await startUpload();

    reportSent(send, TOTAL);
    passTime(4000);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
    });

    expect(screen.getByText('Making your deck')).toBeInTheDocument();
    expect(screen.queryByTestId('upload-progress')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel upload' })).toBeNull();
  });

  it('shows the share sent, the amounts and the time left', async () => {
    const { send } = await startUpload();

    await sendSlowly(send);

    expect(progressLine()).toBe('2.0 MB of 10.0 MB · less than a minute left');
    expect(screen.queryByText('Making your deck')).toBeNull();
    expect(
      screen.getByText('Keep this tab open until your deck is ready.')
    ).toBeInTheDocument();
  });

  it('gives the time left in minutes on a slower connection', async () => {
    const { send } = await startUpload();

    reportSent(send, MB);
    passTime(10_000);
    reportSent(send, 1.5 * MB);

    expect(
      await screen.findByText('Uploading 15%', { selector: 'p' })
    ).toBeVisible();
    expect(progressLine()).toBe('1.5 MB of 10.0 MB · about 3 minutes left');
  });

  it('exposes the bar as a progress bar with the share sent', async () => {
    const { send } = await startUpload();

    await sendSlowly(send);

    const bar = screen.getByRole('progressbar', { name: 'Upload progress' });
    expect(bar).toHaveAttribute('aria-valuenow', '20');
    expect(bar).toHaveAttribute(
      'aria-valuetext',
      '2.0 MB of 10.0 MB · less than a minute left'
    );
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', '100');
  });

  it('announces the share first shown, then each quarter, not every percent', async () => {
    const { container, send } = await startUpload();

    await sendSlowly(send);
    expect(liveRegion(container)?.textContent).toBe('Uploading 20%');

    reportSent(send, 2.4 * MB);
    await screen.findByText('Uploading 24%', { selector: 'p' });
    expect(liveRegion(container)?.textContent).toBe('Uploading 20%');

    reportSent(send, 5.6 * MB);

    await waitFor(() =>
      expect(liveRegion(container)?.textContent).toBe('Uploading 50%')
    );
  });

  it('says the upload is done and the deck is being made once the last byte is sent', async () => {
    const { send } = await startUpload();
    await sendSlowly(send);

    reportSent(send, TOTAL);

    expect(screen.getByText('Uploaded. Making your deck')).toBeInTheDocument();
    expect(screen.queryByTestId('upload-progress')).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel upload' })).toBeNull();
  });

  it('warns when nothing has got through for ten seconds', async () => {
    const { container, send } = await startUpload();
    await sendSlowly(send);

    passTime(11_000);

    const warning =
      'Nothing is getting through right now. Check your connection.';
    expect(await screen.findByText(warning, { selector: 'p' })).toBeVisible();
    expect(progressLine()).toBe('2.0 MB of 10.0 MB');
    expect(liveRegion(container)?.textContent).toBe(warning);
  });

  it('warns early when the upload cannot finish inside the fifteen minute limit', async () => {
    const { send } = await startUpload();

    reportSent(send, 0.1 * MB);
    passTime(20_000);
    reportSent(send, 0.2 * MB);

    expect(
      await screen.findByText(
        "At this speed the upload won't finish. Uploads stop after 15 minutes, so cancel and try a faster connection or a smaller file.",
        { selector: 'p' }
      )
    ).toBeVisible();
  });

  it('stops the upload and returns to the empty drop zone on Cancel upload', async () => {
    const { container, send } = await startUpload();
    await sendSlowly(send);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel upload' }));

    await waitFor(() =>
      expect(
        container.querySelector('[data-testid="converting-file-line"]')
      ).toBeNull()
    );
    expect(send.init.signal?.aborted).toBe(true);
    expect(screen.queryByTestId('upload-progress')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(track).toHaveBeenCalledWith('upload_cancelled', {
      stage: 'uploading',
      by: 'button',
      percent_sent: 20,
    });
    expect(vi.mocked(track).mock.calls.map(([name]) => name)).not.toContain(
      'upload_failed'
    );
  });

  it('says the upload was cancelled and puts focus on the file input', async () => {
    const { container, send } = await startUpload();
    await sendSlowly(send);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel upload' }));

    await waitFor(() =>
      expect(liveRegion(container)?.textContent).toBe('Upload cancelled.')
    );
    expect(container.querySelector('input[type="file"]')).toHaveFocus();
  });

  it('labels the next upload as making the deck, not as uploaded', async () => {
    const { send } = await startUpload();
    await sendSlowly(send);
    reportSent(send, TOTAL);
    expect(screen.getByText('Uploaded. Making your deck')).toBeInTheDocument();
    await act(async () => {
      send.answer(
        new Response(JSON.stringify({ code: 'unknown', message: 'No text.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    });
    await screen.findByText("We couldn't make this deck");

    await dropFile('second.pdf');
    await waitFor(() => expect(held.sends).toHaveLength(2));

    expect(screen.getByText('Making your deck')).toBeInTheDocument();
    expect(screen.queryByText('Uploaded. Making your deck')).toBeNull();
  });

  it('labels a sample deck run after a slow upload as making the deck', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url === '/api/upload/sample'
          ? new Promise(() => {})
          : Promise.resolve(new Response(null, { status: 204 }))
      )
    );
    const { send } = await startUpload(true);
    await sendSlowly(send);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel upload' }));
    const sample = await screen.findByRole('button', { name: 'Try a sample' });
    await waitFor(() => expect(readUploadZoneActivity()).toBe('idle'));

    await act(async () => {
      fireEvent.click(sample);
    });

    expect(screen.getByText('Making your deck')).toBeInTheDocument();
    expect(screen.queryByText('Uploaded. Making your deck')).toBeNull();
    expect(screen.queryByTestId('upload-progress')).toBeNull();
  });

  it('does not say cancelled again when a later sample run returns to the empty zone', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          url === '/api/upload/sample'
            ? new Response('fake', {
                status: 200,
                headers: {
                  'Content-Type': 'application/apkg',
                  'Content-Disposition': 'attachment; filename="Sample.apkg"',
                  'X-Card-Count': '8',
                },
              })
            : new Response(null, { status: 204 })
        )
      )
    );
    const { container, send } = await startUpload(true);
    await sendSlowly(send);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel upload' }));
    await waitFor(() =>
      expect(liveRegion(container)?.textContent).toBe('Upload cancelled.')
    );
    // The form reads its zone state from a ref that a passive effect keeps in
    // step with the render. The message above appears with that render, so the
    // effect can still be pending; a click now would find the zone 'converting'
    // and the sample would be ignored. Flush it first.
    await act(async () => {});
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try a sample' }));
    });

    fireEvent.click(await screen.findByText('Convert your own file'));

    await screen.findByText('Drop your files here');
    expect(liveRegion(container)?.textContent).not.toBe('Upload cancelled.');
  });

  it('does not offer to resume an upload that was cancelled', async () => {
    const { send } = await startUpload();
    await sendSlowly(send);
    expect(await getPendingUploadStore().load()).toMatchObject({
      filename: 'lecture.pdf',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel upload' }));

    await waitFor(async () =>
      expect(await getPendingUploadStore().load()).toBeNull()
    );
  });

  it('records how far the upload got when the page is left mid-send', async () => {
    const { send } = await startUpload();
    await sendSlowly(send);

    act(() => {
      globalThis.dispatchEvent(new Event('pagehide'));
    });

    expect(track).toHaveBeenCalledWith('upload_cancelled', {
      stage: 'uploading',
      percent_sent: 20,
    });
  });

  it('still records a page left while the deck is being made as converting', async () => {
    const { send } = await startUpload();
    reportSent(send, TOTAL);

    act(() => {
      globalThis.dispatchEvent(new Event('pagehide'));
    });

    expect(track).toHaveBeenCalledWith('upload_cancelled', {
      stage: 'converting',
    });
  });

  it('shows the uploading line in the reader language', async () => {
    await i18n.changeLanguage('de');
    const { send } = await startUpload();

    reportSent(send, MB);
    passTime(4000);
    reportSent(send, 2 * MB);

    expect(
      await screen.findByText('Upload läuft: 20 %', { selector: 'p' })
    ).toBeVisible();
    expect(progressLine()).toBe(
      '2.0 MB von 10.0 MB · noch weniger als eine Minute'
    );
  });
});
