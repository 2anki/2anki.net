import { act, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import UploadForm from './UploadForm';
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { useCardUsage } from '../../../../lib/hooks/useCardUsage';
import { track } from '../../../../lib/analytics/track';
import { mockDevice } from '../../../../test/mockDevice';
import { forgetNoticesShownThisLoad } from '../../../../lib/analytics/trackNoticeOncePerLoad';
import { resetPendingUploadStoreForTests } from '../../../../lib/upload/pendingUpload';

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
  })),
}));

vi.mock('../../../../lib/hooks/useCardUsage', () => ({
  useCardUsage: vi.fn(() => null),
  CARD_USAGE_QUERY_KEY: ['cardUsage'],
}));

const UPLOAD_NOTICE = /can't save your deck to your phone/;

function setLocals(user: { id: number } | null) {
  vi.mocked(useUserLocals).mockReturnValue({
    data: { user, locals: user ? { owner: user.id } : {}, features: {} },
    isLoading: false,
    error: null,
    isError: false,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useUserLocals>);
}

function renderUploadForm() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <UploadForm setErrorMessage={vi.fn()} />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

function localPanel(container: HTMLElement): HTMLElement {
  const panel = container.querySelector<HTMLElement>('#upload-panel-local');
  if (panel == null) throw new Error('local drop zone not rendered');
  return panel;
}

describe('UploadForm in an in-app browser', () => {
  let restoreDevice = () => {};

  beforeEach(() => {
    forgetNoticesShownThisLoad();
    resetPendingUploadStoreForTests();
    setLocals(null);
    vi.mocked(useCardUsage).mockReturnValue(null);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status: 204 })))
    );
  });

  afterEach(() => {
    restoreDevice();
    vi.mocked(track).mockClear();
    vi.unstubAllGlobals();
  });

  it('tells an Instagram visitor on iPhone to open the page in Safari before choosing a file', () => {
    restoreDevice = mockDevice('instagramIphone');
    const { container } = renderUploadForm();

    const notice = screen.getByText(UPLOAD_NOTICE);
    expect(notice).toHaveTextContent(
      "This app's built-in browser can't save your deck to your phone. Open this page in Safari from the app's menu, or copy the link, then choose your file there."
    );
    expect(localPanel(container)).not.toContainElement(notice);
    expect(
      screen.getByRole('textbox', { name: 'Link to this page' })
    ).toHaveValue(globalThis.location.href);
    expect(track).toHaveBeenCalledWith('in_app_browser_notice_shown', {
      surface: 'upload',
      platform: 'ios',
    });
  });

  it('names Chrome for an Android WebView', () => {
    restoreDevice = mockDevice('androidWebview');
    renderUploadForm();

    expect(screen.getByText(UPLOAD_NOTICE)).toHaveTextContent(
      "Open this page in Chrome from the app's menu"
    );
  });

  it.each(['iphone', 'mac'] as const)(
    'shows no notice in %s Safari',
    (device) => {
      restoreDevice = mockDevice(device);
      renderUploadForm();

      expect(screen.queryByText(UPLOAD_NOTICE)).not.toBeInTheDocument();
      expect(track).not.toHaveBeenCalledWith(
        'in_app_browser_notice_shown',
        expect.anything()
      );
    }
  );

  it('shows the notice to a signed-in visitor with cards left this month', () => {
    restoreDevice = mockDevice('instagramIphone');
    setLocals({ id: 7 });
    vi.mocked(useCardUsage).mockReturnValue({
      cards_used: 10,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    } as ReturnType<typeof useCardUsage>);
    renderUploadForm();

    expect(screen.getByText(UPLOAD_NOTICE)).toBeInTheDocument();
  });

  it('leaves the monthly limit wall without the notice, since no file can be chosen there', () => {
    restoreDevice = mockDevice('instagramIphone');
    setLocals({ id: 7 });
    vi.mocked(useCardUsage).mockReturnValue({
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    } as ReturnType<typeof useCardUsage>);
    const { container } = renderUploadForm();

    expect(localPanel(container).className).toMatch(/dropZoneLimitWall/);
    expect(screen.queryByText(UPLOAD_NOTICE)).not.toBeInTheDocument();
  });

  it('takes the notice away once a file is on its way', async () => {
    restoreDevice = mockDevice('instagramIphone');
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url === '/api/upload/file'
          ? new Promise(() => {})
          : Promise.resolve(new Response(null, { status: 204 }))
      )
    );
    const { container } = renderUploadForm();
    const input = container.querySelector<HTMLInputElement>('#pakker');
    if (input == null) throw new Error('file input not rendered');
    Object.defineProperty(input, 'files', {
      value: null,
      writable: true,
      configurable: true,
    });
    input.removeAttribute('required');
    expect(screen.getByText(UPLOAD_NOTICE)).toBeInTheDocument();

    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', {
      value: {
        items: [],
        files: [new File(['x'], 'lecture.pdf', { type: 'application/pdf' })],
      },
    });
    await act(async () => {
      document.body.dispatchEvent(drop);
    });

    await waitFor(() =>
      expect(screen.queryByText(UPLOAD_NOTICE)).not.toBeInTheDocument()
    );
  });
});
