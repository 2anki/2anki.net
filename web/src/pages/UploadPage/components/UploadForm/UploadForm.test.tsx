import {
  render,
  act,
  waitFor,
  fireEvent,
  screen,
  within,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  test,
  vi,
  type Mock,
} from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

import { StrictMode } from 'react';
import UploadForm from './UploadForm';
import formStyles from './UploadForm.module.css';
import { AI_GIFT_QUERY_KEY } from '../../../../lib/hooks/useAiGift';
import { AI_CREDITS_QUERY_KEY } from '../../../../lib/hooks/useAiCredits';
import {
  readUploadZoneActivity,
  subscribeUploadZoneActivity,
  type UploadZoneActivity,
} from '../../../../lib/upload/uploadZoneActivity';
import {
  aiPreviewCheckoutMarked,
  clearAiPreviewCheckout,
  markAiPreviewCheckout,
} from '../../../../components/AiPreviewGate/aiPreviewCheckout';
import i18n from '../../../../lib/i18n';
import CardOption from '../../../../lib/data_layer/model/CardOption';
import {
  markAiSwitch,
  noteSessionAiProvider,
  resetSessionAiProviderForTests,
} from '../../../../lib/data_layer/aiConsent';
import { turnOffUploadAi } from '../../../../lib/data_layer/aiChoice';
import { saveAiProvider } from '../../../../lib/aiProvider/aiProviderSave';
import { syncLocalStorage } from '../../../../lib/data_layer/syncLocalStorage';
import { recordPdfPagePairsChoice } from '../../../../lib/upload/pdfFallback';

vi.mock('./helpers/sendUpload');
vi.mock('../../../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../../../lib/hooks/useUserLocals', () => ({
  useUserLocals: vi.fn(() => ({
    data: undefined,
    isLoading: false,
    error: null,
    isError: false,
    refetch: vi.fn(),
  })),
}));

vi.mock('../../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: vi.fn(() => ({
    startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
    getUploads: vi.fn().mockResolvedValue([]),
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

import { dropWaitDelays } from './dropWaitPlan';
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { useCardUsage } from '../../../../lib/hooks/useCardUsage';
import { get2ankiApi } from '../../../../lib/backend/get2ankiApi';
import { track } from '../../../../lib/analytics/track';
import { reportClientError } from '../../../../lib/reportClientError';
import { UserNotice } from '../../../../lib/errors/UserNotice';
import {
  getPendingUploadStore,
  resetPendingUploadStoreForTests,
  type PendingUpload,
} from '../../../../lib/upload/pendingUpload';
import { clearPassToken, storePassToken } from '../../../../lib/anonymousPass';
import {
  browserSessionForGuestRecord,
  createMemoryLastDeckStore,
  getLastDeckStore,
  keepLastDeck,
  lastDeckGoneAtSignIn,
  reportLastDeckGoneAtSignIn,
  resetLastDeckStoreForTests,
  installLastDeckStoreForTests,
} from '../../../../lib/upload/lastDeck';
import {
  RecoveryStorageBusyError,
  RecoveryUnavailableError,
} from '../../../../lib/backend/Backend';

const mockReportClientError = vi.mocked(reportClientError);
const mockUseUserLocals = vi.mocked(useUserLocals);

function answerSignedOut() {
  mockUseUserLocals.mockReturnValue({
    data: { user: { email_verified: false }, locals: {} },
    isLoading: false,
    error: null,
    isError: false,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useUserLocals>);
  onTestFinished(() => {
    mockUseUserLocals.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
  });
}
const mockUseCardUsage = vi.mocked(useCardUsage);
const mockGet2ankiApi = vi.mocked(get2ankiApi);

beforeEach(() => {
  resetPendingUploadStoreForTests();
  resetLastDeckStoreForTests();
});

type AnalyticsGlobals = {
  hj?: ReturnType<typeof vi.fn>;
  gtag?: ReturnType<typeof vi.fn>;
};

function renderUploadForm(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>
    </MemoryRouter>
  );
}

function stubPassReturn(passSession: string): void {
  vi.stubGlobal('location', {
    search: `?pass_session=${passSession}`,
    href: `http://localhost/upload?pass_session=${passSession}`,
    origin: 'http://localhost',
  });
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:deck');
}

function apkgResumeResponse(): Response {
  return {
    status: 200,
    redirected: false,
    headers: new Headers({
      'Content-Type': 'application/octet-stream',
      'X-Card-Count': '58',
      'File-Name': 'notes.apkg',
    }),
    blob: () => Promise.resolve(new Blob(['APKG'])),
  } as unknown as Response;
}

function okApkgFetch(): Mock {
  return vi.fn().mockResolvedValue({
    redirected: false,
    status: 200,
    headers: new Headers({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="deck.apkg"',
      'X-Card-Count': '5',
    }),
    blob: () => Promise.resolve(new Blob(['fake'])),
  });
}

function aiFlagFromFetch(fetchMock: Mock, url: string): string | null {
  const call = fetchMock.mock.calls.find((c) => c[0] === url);
  const body = call?.[1]?.body as FormData | undefined;
  return body ? (body.get('claude-ai-flashcards') as string | null) : null;
}

function companyFromFetch(fetchMock: Mock, url: string): unknown {
  const call = fetchMock.mock.calls.find((c) => c[0] === url);
  return (call?.[1]?.body as FormData | undefined)?.get('ai-provider');
}

function statusResponse(status: number): Response {
  return {
    status,
    redirected: false,
    headers: new Headers(),
  } as unknown as Response;
}

function installResumeApi(
  resumeAiPreview: Mock,
  claimHeldDeckWithPass: Mock = vi.fn().mockResolvedValue(statusResponse(404))
): () => void {
  const previousImpl = mockGet2ankiApi.getMockImplementation();
  mockGet2ankiApi.mockReturnValue({
    startPassCheckout: vi.fn(),
    getUploads: vi.fn().mockResolvedValue([]),
    getHeldDeck: vi.fn().mockResolvedValue(null),
    resumeAiPreview,
    claimHeldDeckWithPass,
  } as unknown as ReturnType<typeof get2ankiApi>);
  return () => {
    mockGet2ankiApi.mockReset();
    if (previousImpl) mockGet2ankiApi.mockImplementation(previousImpl);
  };
}

describe('UploadForm', () => {
  afterEach(() => {
    globalThis.localStorage.removeItem('2anki_pass_token');
    vi.unstubAllGlobals();
  });

  test('no null classes', () => {
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    expect(container.querySelector('.null')).toBeNull();
  });

  test('resumes the AI preview on return from checkout, using the fresh pass token', async () => {
    // A stale token from a previous visit must not win over this return's.
    globalThis.localStorage.setItem('2anki_pass_token', 'cs_stale');
    stubPassReturn('cs_fresh');
    const resumeAiPreview = vi.fn().mockResolvedValue(apkgResumeResponse());
    const restore = installResumeApi(resumeAiPreview);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      await waitFor(() =>
        expect(resumeAiPreview).toHaveBeenCalledWith('cs_fresh')
      );
    } finally {
      restore();
    }
  });

  test('resumes for a first-time buyer with no stored token, using the return token', async () => {
    // No token in localStorage: the only source is this return's URL param.
    const resumeAiPreview = vi.fn().mockResolvedValue(apkgResumeResponse());
    stubPassReturn('cs_firsttime');
    const restore = installResumeApi(resumeAiPreview);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      await waitFor(() =>
        expect(resumeAiPreview).toHaveBeenCalledWith('cs_firsttime')
      );
    } finally {
      restore();
    }
  });

  test('shows the drop-again notice when the buyer has neither a preview nor a held deck', async () => {
    stubPassReturn('cs_gone');
    const resumeAiPreview = vi.fn().mockResolvedValue({
      status: 404,
      redirected: false,
      headers: new Headers(),
    } as unknown as Response);
    const claimHeldDeckWithPass = vi
      .fn()
      .mockResolvedValue(statusResponse(404));
    const restore = installResumeApi(resumeAiPreview, claimHeldDeckWithPass);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText(
          'Your pass is active. Drop your file again to get every card.'
        )
      ).toBeInTheDocument();
      expect(claimHeldDeckWithPass).toHaveBeenCalledWith(
        'cs_gone',
        expect.any(Object)
      );
    } finally {
      restore();
    }
  });

  test('tells the page the zone is busy while the pass-return notice is up', async () => {
    stubPassReturn('cs_gone_notice');
    const resumeAiPreview = vi.fn().mockResolvedValue({
      status: 404,
      redirected: false,
      headers: new Headers(),
    } as unknown as Response);
    const claimHeldDeckWithPass = vi
      .fn()
      .mockResolvedValue(statusResponse(404));
    const restore = installResumeApi(resumeAiPreview, claimHeldDeckWithPass);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      await screen.findByText(
        'Your pass is active. Drop your file again to get every card.'
      );

      expect(readUploadZoneActivity()).toBe('busy');
    } finally {
      restore();
    }
  });

  test("shows the refusal's own advice when the pass claim is nested too deeply", async () => {
    stubPassReturn('cs_nested');
    const claimHeldDeckWithPass = vi.fn().mockResolvedValue({
      ...statusResponse(400),
      json: () => Promise.resolve({ code: 'nested_too_deeply' }),
    });
    const restore = installResumeApi(vi.fn(), claimHeldDeckWithPass);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText(
          'This file has too many blocks nested inside each other to convert. Move the most deeply nested blocks to the top level, then upload the file again.'
        )
      ).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  test('an AI preview buyer gets the AI deck once the held claim finds nothing', async () => {
    stubPassReturn('cs_preview');
    const resumeAiPreview = vi.fn().mockResolvedValue(apkgResumeResponse());
    const claimHeldDeckWithPass = vi
      .fn()
      .mockResolvedValue(statusResponse(404));
    const restore = installResumeApi(resumeAiPreview, claimHeldDeckWithPass);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText('Your deck is ready: 58 cards.')
      ).toBeInTheDocument();
      expect(claimHeldDeckWithPass).toHaveBeenCalledTimes(1);
      expect(resumeAiPreview).toHaveBeenCalledWith('cs_preview');
    } finally {
      restore();
    }
  });

  test('an AI preview buyer with an old, used held deck still gets the AI deck', async () => {
    stubPassReturn('cs_preview_old_hold');
    const resumeAiPreview = vi.fn().mockResolvedValue(apkgResumeResponse());
    const claimHeldDeckWithPass = vi
      .fn()
      .mockResolvedValue(statusResponse(410));
    const restore = installResumeApi(resumeAiPreview, claimHeldDeckWithPass);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText('Your deck is ready: 58 cards.')
      ).toBeInTheDocument();
      expect(resumeAiPreview).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  test('downloads the held deck with the pass and never asks the AI preview', async () => {
    globalThis.localStorage.setItem('basic-reversed', 'true');
    stubPassReturn('cs_held');
    const resumeAiPreview = vi.fn();
    const claimHeldDeckWithPass = vi
      .fn()
      .mockResolvedValue(apkgResumeResponse());
    const onPassDeckStarted = vi.fn();
    const restore = installResumeApi(resumeAiPreview, claimHeldDeckWithPass);

    try {
      renderUploadForm(
        <UploadForm
          setErrorMessage={vi.fn()}
          onPassDeckStarted={onPassDeckStarted}
        />
      );
      expect(
        await screen.findByText('Your deck is ready: 58 cards.')
      ).toBeInTheDocument();
      expect(claimHeldDeckWithPass).toHaveBeenCalledTimes(1);
      const [token, cardOptions] = claimHeldDeckWithPass.mock.calls[0];
      expect(token).toBe('cs_held');
      expect(cardOptions).toMatchObject({ 'basic-reversed': 'true' });
      expect(cardOptions).not.toHaveProperty('2anki_pass_token');
      expect(resumeAiPreview).not.toHaveBeenCalled();
      expect(onPassDeckStarted).toHaveBeenCalled();
      expect(
        screen.queryByText(/Drop your file again/)
      ).not.toBeInTheDocument();
    } finally {
      globalThis.localStorage.removeItem('basic-reversed');
      restore();
    }
  });

  test('says it is checking the pass, not building an AI deck, while the held claim runs', async () => {
    stubPassReturn('cs_building');
    let finish: (response: Response) => void = () => {};
    const claimHeldDeckWithPass = vi.fn().mockReturnValue(
      new Promise<Response>((resolve) => {
        finish = resolve;
      })
    );
    const restore = installResumeApi(vi.fn(), claimHeldDeckWithPass);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText('Checking your pass.')
      ).toBeInTheDocument();
      expect(screen.queryByText(/AI deck/)).not.toBeInTheDocument();
      await act(async () => {
        finish(apkgResumeResponse());
      });
      expect(
        await screen.findByText('Your deck is ready: 58 cards.')
      ).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  test('claims the held deck once under a StrictMode double mount', async () => {
    stubPassReturn('cs_strict');
    const claimHeldDeckWithPass = vi
      .fn()
      .mockResolvedValue(apkgResumeResponse());
    const restore = installResumeApi(vi.fn(), claimHeldDeckWithPass);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    try {
      render(
        <StrictMode>
          <MemoryRouter>
            <QueryClientProvider client={queryClient}>
              <UploadForm setErrorMessage={vi.fn()} />
            </QueryClientProvider>
          </MemoryRouter>
        </StrictMode>
      );
      expect(
        await screen.findByText('Your deck is ready: 58 cards.')
      ).toBeInTheDocument();
      expect(claimHeldDeckWithPass).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  test('waits for a pass the checkout has not confirmed yet, then claims the held deck', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stubPassReturn('cs_late');
    const resumeAiPreview = vi.fn();
    const claimHeldDeckWithPass = vi
      .fn()
      .mockResolvedValueOnce(statusResponse(403))
      .mockResolvedValue(apkgResumeResponse());
    const restore = installResumeApi(resumeAiPreview, claimHeldDeckWithPass);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(
        await screen.findByText('Your deck is ready: 58 cards.')
      ).toBeInTheDocument();
      expect(claimHeldDeckWithPass).toHaveBeenCalledTimes(2);
      expect(resumeAiPreview).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      restore();
    }
  });

  test('stops saying the payment is confirming once the retried claim goes through', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stubPassReturn('cs_late_build');
    let finish: (response: Response) => void = () => {};
    const claimHeldDeckWithPass = vi
      .fn()
      .mockResolvedValueOnce(statusResponse(403))
      .mockReturnValue(
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
      );
    const restore = installResumeApi(vi.fn(), claimHeldDeckWithPass);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText('Confirming your payment.')
      ).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4500);
      });
      expect(claimHeldDeckWithPass).toHaveBeenCalledTimes(2);
      expect(screen.getByText('Checking your pass.')).toBeInTheDocument();
      expect(
        screen.queryByText('Confirming your payment.')
      ).not.toBeInTheDocument();
      await act(async () => {
        finish(apkgResumeResponse());
      });
      expect(
        await screen.findByText('Your deck is ready: 58 cards.')
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
      restore();
    }
  });

  test('keeps saying the payment is confirming while a quick retry is refused again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stubPassReturn('cs_still_unconfirmed');
    const claimHeldDeckWithPass = vi
      .fn()
      .mockResolvedValueOnce(statusResponse(403))
      .mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            setTimeout(() => resolve(statusResponse(403)), 300);
          })
      );
    const restore = installResumeApi(vi.fn(), claimHeldDeckWithPass);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText('Confirming your payment.')
      ).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_500);
      });
      expect(claimHeldDeckWithPass).toHaveBeenCalledTimes(2);
      expect(screen.getByText('Confirming your payment.')).toBeInTheDocument();
      expect(screen.queryByText('Checking your pass.')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
      restore();
    }
  });

  test('leaves the form announcement to the pass return region while the pass is checked', async () => {
    stubPassReturn('cs_one_voice');
    const claimHeldDeckWithPass = vi
      .fn()
      .mockReturnValue(new Promise<Response>(() => {}));
    const restore = installResumeApi(vi.fn(), claimHeldDeckWithPass);

    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      expect(
        await screen.findByText('Checking your pass.')
      ).toBeInTheDocument();
      const formAnnouncement = container.querySelector(
        'output[aria-live="polite"]'
      );
      expect(formAnnouncement).toHaveTextContent(/^$/);
    } finally {
      restore();
    }
  });

  test('keeps the pass return region empty and hidden for a visitor who is not back from checkout', () => {
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const regions = [
      ...container.querySelectorAll('p[role="status"][aria-live="polite"]'),
    ];
    expect(regions).toHaveLength(1);
    expect(regions[0]).toHaveTextContent(/^$/);
    expect(regions[0].className).toMatch(/srOnly/);
  });

  test('announces the pass return status and its notice in one persistent live region', async () => {
    stubPassReturn('cs_one_region');
    let finish: (response: Response) => void = () => {};
    const claimHeldDeckWithPass = vi.fn().mockReturnValue(
      new Promise<Response>((resolve) => {
        finish = resolve;
      })
    );
    const restore = installResumeApi(
      vi.fn().mockResolvedValue(statusResponse(404)),
      claimHeldDeckWithPass
    );

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      const region = await screen.findByText('Checking your pass.');
      expect(region).toHaveAttribute('role', 'status');
      await act(async () => {
        finish(statusResponse(404));
      });
      const notice = await screen.findByText(
        'Your pass is active. Drop your file again to get every card.'
      );
      expect(notice).toBe(region);
    } finally {
      restore();
    }
  });

  test('says the payment is still confirming when the pass never clears', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stubPassReturn('cs_unconfirmed');
    const resumeAiPreview = vi.fn();
    const claimHeldDeckWithPass = vi
      .fn()
      .mockResolvedValue(statusResponse(403));
    const restore = installResumeApi(resumeAiPreview, claimHeldDeckWithPass);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText('Confirming your payment.')
      ).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_500);
      });
      expect(screen.getByText('Confirming your payment.')).toBeInTheDocument();
      expect(screen.queryByText('Checking your pass.')).not.toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(
        await screen.findByText(
          'Your payment is still being confirmed. Wait a minute, then drop your file again.'
        )
      ).toBeInTheDocument();
      expect(claimHeldDeckWithPass).toHaveBeenCalledTimes(6);
      expect(resumeAiPreview).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      restore();
    }
  });

  test.each([
    ['errors', () => Promise.resolve(statusResponse(500))],
    ['throws', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])(
    'still resumes the AI preview when the held claim %s',
    async (_label, heldOutcome) => {
      stubPassReturn('cs_preview_held_down');
      const resumeAiPreview = vi.fn().mockResolvedValue(apkgResumeResponse());
      const claimHeldDeckWithPass = vi.fn().mockImplementation(heldOutcome);
      const restore = installResumeApi(resumeAiPreview, claimHeldDeckWithPass);

      try {
        renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
        expect(
          await screen.findByText('Your deck is ready: 58 cards.')
        ).toBeInTheDocument();
        expect(resumeAiPreview).toHaveBeenCalledWith('cs_preview_held_down');
      } finally {
        restore();
      }
    }
  );

  test('keeps the AI error when the AI resume itself throws', async () => {
    stubPassReturn('cs_ai_down');
    const resumeAiPreview = vi
      .fn()
      .mockRejectedValue(new TypeError('Failed to fetch'));
    const restore = installResumeApi(resumeAiPreview);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText(/Something went wrong finishing your AI deck/)
      ).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  test.each([
    [
      'both error',
      () => Promise.resolve(statusResponse(500)),
      () => Promise.resolve(statusResponse(503)),
    ],
    [
      'both throw',
      () => Promise.reject(new TypeError('Failed to fetch')),
      () => Promise.reject(new TypeError('Failed to fetch')),
    ],
  ])(
    'tells a held-deck buyer about the full deck, not an AI deck, when %s',
    async (_label, heldOutcome, previewOutcome) => {
      stubPassReturn('cs_all_down');
      const restore = installResumeApi(
        vi.fn().mockImplementation(previewOutcome),
        vi.fn().mockImplementation(heldOutcome)
      );

      try {
        renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
        expect(
          await screen.findByText(
            "We couldn't build your full deck. Drop the file again, or email support@2anki.net."
          )
        ).toBeInTheDocument();
        expect(screen.queryByText(/AI deck/)).not.toBeInTheDocument();
      } finally {
        restore();
      }
    }
  );

  test('never says an AI deck is building for a buyer who did not use the AI preview', async () => {
    stubPassReturn('cs_from_limit');
    const resumeAiPreview = vi
      .fn()
      .mockReturnValue(new Promise<Response>(() => {}));
    const claimHeldDeckWithPass = vi
      .fn()
      .mockResolvedValue(statusResponse(404));
    const restore = installResumeApi(resumeAiPreview, claimHeldDeckWithPass);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      await waitFor(() => expect(resumeAiPreview).toHaveBeenCalled());
      expect(screen.getByText('Checking your pass.')).toBeInTheDocument();
      expect(screen.queryByText(/AI deck/)).not.toBeInTheDocument();
    } finally {
      restore();
    }
  });

  test('says the AI deck is building for a visitor back from the AI preview checkout, then forgets it', async () => {
    markAiPreviewCheckout();
    stubPassReturn('cs_from_preview');
    let finish: (response: Response) => void = () => {};
    const resumeAiPreview = vi.fn().mockReturnValue(
      new Promise<Response>((resolve) => {
        finish = resolve;
      })
    );
    const restore = installResumeApi(resumeAiPreview);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText(
          'Day Pass active. Building your full AI deck now.'
        )
      ).toBeInTheDocument();
      await act(async () => {
        finish(apkgResumeResponse());
      });
      expect(
        await screen.findByText('Your deck is ready: 58 cards.')
      ).toBeInTheDocument();
      expect(aiPreviewCheckoutMarked()).toBe(false);
    } finally {
      clearAiPreviewCheckout();
      restore();
    }
  });

  test('forgets the AI preview checkout when the pass return is abandoned', async () => {
    markAiPreviewCheckout();
    stubPassReturn('cs_left_page');
    const resumeAiPreview = vi
      .fn()
      .mockReturnValue(new Promise<Response>(() => {}));
    const restore = installResumeApi(resumeAiPreview);

    try {
      const { unmount } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      await waitFor(() => expect(resumeAiPreview).toHaveBeenCalled());
      unmount();
      expect(aiPreviewCheckoutMarked()).toBe(false);
    } finally {
      clearAiPreviewCheckout();
      restore();
    }
  });

  test('names the pass, not the Day Pass, when the held deck is gone and no preview waits', async () => {
    stubPassReturn('cs_expired_hold');
    const resumeAiPreview = vi.fn().mockResolvedValue(statusResponse(404));
    const claimHeldDeckWithPass = vi
      .fn()
      .mockResolvedValue(statusResponse(410));
    const restore = installResumeApi(resumeAiPreview, claimHeldDeckWithPass);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText(
          'Your pass is active. Drop your file again to get every card.'
        )
      ).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  test('says no cards were found when the held deck rebuilds empty', async () => {
    stubPassReturn('cs_empty');
    const claimHeldDeckWithPass = vi
      .fn()
      .mockResolvedValue(statusResponse(400));
    const restore = installResumeApi(vi.fn(), claimHeldDeckWithPass);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText(/We couldn't find cards in that file/)
      ).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  test('says the full deck failed when the held claim errors', async () => {
    stubPassReturn('cs_broken');
    const resumeAiPreview = vi.fn().mockResolvedValue(statusResponse(404));
    const claimHeldDeckWithPass = vi
      .fn()
      .mockResolvedValue(statusResponse(500));
    const restore = installResumeApi(resumeAiPreview, claimHeldDeckWithPass);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText(
          "We couldn't build your full deck. Drop the file again, or email support@2anki.net."
        )
      ).toBeInTheDocument();
      expect(resumeAiPreview).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  test('says the full deck failed, not the AI deck, when the held claim throws', async () => {
    stubPassReturn('cs_offline');
    const claimHeldDeckWithPass = vi
      .fn()
      .mockRejectedValue(new TypeError('Failed to fetch'));
    const restore = installResumeApi(
      vi.fn().mockResolvedValue(statusResponse(404)),
      claimHeldDeckWithPass
    );

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText(
          "We couldn't build your full deck. Drop the file again, or email support@2anki.net."
        )
      ).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  test('says Claude declined the file when the resume is refused', async () => {
    stubPassReturn('cs_declined');
    const resumeAiPreview = vi.fn().mockResolvedValue({
      status: 400,
      redirected: false,
      headers: new Headers(),
      json: () => Promise.resolve({ code: 'claude_refusal' }),
    } as unknown as Response);
    const restore = installResumeApi(resumeAiPreview);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText(
          'The AI declined to make cards from that file. Turn AI off and drop it again to make a deck from its structure.'
        )
      ).toBeInTheDocument();
      expect(
        screen.queryByText(/We couldn't find cards in that file/)
      ).not.toBeInTheDocument();
    } finally {
      restore();
    }
  });

  test.each([
    [
      'held deck',
      (timedOut: Response) =>
        installResumeApi(vi.fn(), vi.fn().mockResolvedValue(timedOut)),
    ],
    [
      'AI deck',
      (timedOut: Response) =>
        installResumeApi(vi.fn().mockResolvedValue(timedOut)),
    ],
  ])(
    'tells a pass buyer to split the file when building the %s takes too long',
    async (_label, install) => {
      stubPassReturn('cs_too_slow');
      const restore = install({
        status: 400,
        redirected: false,
        headers: new Headers(),
        json: () => Promise.resolve({ code: 'worker_timeout' }),
      } as unknown as Response);

      try {
        renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
        expect(
          await screen.findByText(
            'This conversion took longer than the time budget. Try splitting the file into smaller pieces, or remove very large embedded images.'
          )
        ).toBeInTheDocument();
        expect(
          screen.queryByText(/We couldn't find cards in that file/)
        ).not.toBeInTheDocument();
      } finally {
        restore();
      }
    }
  );

  test('says no cards were found when the resume builds an empty deck', async () => {
    stubPassReturn('cs_resume_empty');
    const resumeAiPreview = vi.fn().mockResolvedValue({
      status: 400,
      redirected: false,
      headers: new Headers(),
      json: () => Promise.resolve({ code: 'empty_export' }),
    } as unknown as Response);
    const restore = installResumeApi(resumeAiPreview);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText(/We couldn't find cards in that file/)
      ).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  test('says the pass is active when the resume finds the preview expired', async () => {
    stubPassReturn('cs_resume_expired');
    const resumeAiPreview = vi.fn().mockResolvedValue({
      status: 410,
      redirected: false,
      headers: new Headers(),
      json: () => Promise.resolve({ code: 'ai_preview_expired' }),
    } as unknown as Response);
    const restore = installResumeApi(resumeAiPreview);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText(
          'Your Day Pass is active. Drop your file again to get every card.'
        )
      ).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  test('says finishing the AI deck failed when the resume answers a server error', async () => {
    stubPassReturn('cs_resume_500');
    const resumeAiPreview = vi.fn().mockResolvedValue({
      status: 500,
      redirected: false,
      headers: new Headers(),
      json: () => Promise.resolve({ code: 'unknown' }),
    } as unknown as Response);
    const restore = installResumeApi(resumeAiPreview);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText(
          "Something went wrong finishing your AI deck. Email support@2anki.net and we'll sort it out."
        )
      ).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  test('shows the out-of-credits notice when the resume is refused for credits', async () => {
    stubPassReturn('cs_nocredits');
    const resumeAiPreview = vi.fn().mockResolvedValue({
      status: 402,
      redirected: false,
      headers: new Headers(),
    } as unknown as Response);
    const restore = installResumeApi(resumeAiPreview);

    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        await screen.findByText(
          'Your Day Pass has no AI credits left. Sign in to add a top-up, then drop your file again.'
        )
      ).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  test('an upload sends the saved card settings and nothing else from this browser', async () => {
    globalThis.localStorage.setItem('deckName', 'Biology');
    globalThis.localStorage.setItem('2anki_pass_token', 'cs_not_a_setting');
    globalThis.localStorage.setItem('2anki-theme', 'dark');
    const fetchMock = vi.fn().mockResolvedValue({
      redirected: false,
      status: 200,
      headers: new Headers({
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="deck.apkg"',
        'X-Card-Count': '5',
      }),
      blob: () => Promise.resolve(new Blob(['fake'])),
    });
    vi.stubGlobal('fetch', fetchMock);
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');

    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const form = container.querySelector('form')!;
      await act(async () => {
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
      });

      const call = fetchMock.mock.calls.find(
        (c) => c[0] === '/api/upload/file'
      );
      expect(call).toBeDefined();
      const body = call![1].body as FormData;
      expect(body.get('deckName')).toBe('Biology');
      expect(body.has('2anki_pass_token')).toBe(false);
      expect(body.has('2anki-theme')).toBe(false);
    } finally {
      globalThis.localStorage.removeItem('deckName');
      globalThis.localStorage.removeItem('2anki_pass_token');
      globalThis.localStorage.removeItem('2anki-theme');
    }
  });

  test('a signed-out upload with a hidden toggle sends AI off, ignoring a leftover localStorage key', async () => {
    // Simulates a landing page other than the AI page: the toggle is hidden
    // (no aiOn prop) but an old session left claude-ai-flashcards=true.
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    const fetchMock = vi.fn().mockResolvedValue({
      redirected: false,
      status: 200,
      headers: new Headers({
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="deck.apkg"',
        'X-Card-Count': '5',
      }),
      blob: () => Promise.resolve(new Blob(['fake'])),
    });
    vi.stubGlobal('fetch', fetchMock);
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');

    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const form = container.querySelector('form')!;
      await act(async () => {
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
      });

      const call = fetchMock.mock.calls.find(
        (c) => c[0] === '/api/upload/file'
      );
      expect(call).toBeDefined();
      const body = call![1].body as FormData;
      expect(body.get('claude-ai-flashcards')).toBe('false');
    } finally {
      globalThis.localStorage.removeItem('claude-ai-flashcards');
    }
  });

  test('tells a Notion export to add answers in Notion when its toggles were skipped for having none', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '4',
          'X-Empty-Back-Count': '2',
          'X-Empty-Back-Source': 'notion',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(
      await screen.findByText(
        /2 toggles had no answer inside and were skipped.*Add an answer to each in Notion/
      )
    ).toBeInTheDocument();
  });

  test('says how many toggles Cherry-pick left out and links to card options', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '2',
          'X-Cherry-Skipped-Count': '4',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(
      await screen.findByText(
        /Cherry-pick is on, so 4 toggles without a 🍒 were left out/
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Change Cherry-pick in card options' })
    ).toHaveAttribute('href', '/card-options?returnTo=/upload');
  });

  const foldedToggleResponse = (count: string | null) => ({
    redirected: false,
    status: 200,
    headers: new Headers({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="deck.apkg"',
      'X-Card-Count': count == null ? '7' : '2',
      'X-Upload-Owner': 'none',
      ...(count == null ? {} : { 'X-Folded-Toggle-Count': count }),
    }),
    blob: () => Promise.resolve(new Blob(['fake'])),
  });

  test('turns nested toggles into their own cards and converts the same file again in one click', async () => {
    localStorage.removeItem('promote-nested-toggles');
    try {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(foldedToggleResponse('5'))
        .mockResolvedValueOnce(foldedToggleResponse(null));
      vi.stubGlobal('fetch', fetchMock);
      globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const input = container.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement;
      const file = new File(['<p>sections</p>'], 'sections.zip', {
        type: 'application/zip',
      });
      Object.defineProperty(input, 'files', { value: [file] });
      const form = container.querySelector('form')!;
      await act(async () => {
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
      });

      expect(
        await screen.findByText(
          "5 toggles were inside other toggles, so they didn't become cards of their own."
        )
      ).toBeInTheDocument();
      expect(track).toHaveBeenCalledWith('folded_toggles_notice_shown', {
        count: 5,
        can_promote: true,
      });
      expect(
        screen.queryByText(
          /The new deck counts toward your monthly card limit\./
        )
      ).toBeNull();

      await act(async () => {
        screen
          .getByRole('button', {
            name: 'Make cards from the inner toggles too',
          })
          .click();
      });

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(2);
      });
      const [, resend] = fetchMock.mock.calls[1] as [string, RequestInit];
      const sent = resend.body as FormData;
      expect(sent.get('promote-nested-toggles')).toBe('true');
      expect((sent.get('pakker') as File).name).toBe('sections.zip');
      expect(localStorage.getItem('promote-nested-toggles')).toBe('true');
      expect(track).toHaveBeenCalledWith('folded_toggles_promoted', {
        count: 5,
      });
      await waitFor(() => {
        expect(
          screen.queryByRole('button', {
            name: 'Make cards from the inner toggles too',
          })
        ).not.toBeInTheDocument();
      });
    } finally {
      localStorage.removeItem('promote-nested-toggles');
    }
  });

  test('holds the bigger deck for sign-up when the resend goes over the free cap', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(foldedToggleResponse('5'))
      .mockResolvedValueOnce({
        redirected: false,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: () =>
          Promise.resolve({
            kind: 'held',
            cardCount: 21,
            cardsHeldBack: 4,
            totalCards: 25,
          }),
      });
    vi.stubGlobal('fetch', fetchMock);
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [new File(['x'], 'sections.zip')],
    });
    const form = container.querySelector('form')!;
    try {
      await act(async () => {
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
      });
      await act(async () => {
        (
          await screen.findByRole('button', {
            name: 'Make cards from the inner toggles too',
          })
        ).click();
      });

      await waitFor(() => {
        const live = container.querySelector('output[aria-live="polite"]');
        expect(live?.textContent).toBe(
          'All 25 cards are ready. Create a free account to download them.'
        );
      });
    } finally {
      localStorage.removeItem('promote-nested-toggles');
    }
  });

  function setPassLocals(subscriber: boolean) {
    mockUseUserLocals.mockReturnValue({
      data: { user: null, locals: { owner: 0, subscriber } },
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
  }

  function restoreSignedOutLocals() {
    mockUseUserLocals.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
  }

  test('shows no running card limit line to a signed-out visitor with an expired pass, whose free cap is per deck', async () => {
    storePassToken('cs_expired_pass');
    setPassLocals(false);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(foldedToggleResponse('5'))
    );
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const input = container.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement;
      Object.defineProperty(input, 'files', {
        value: [new File(['x'], 'sections.zip')],
      });
      const form = container.querySelector('form')!;
      await act(async () => {
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
      });

      await screen.findByRole('button', {
        name: 'Make cards from the inner toggles too',
      });
      expect(
        screen.queryByText(
          /The new deck counts toward your monthly card limit\./
        )
      ).toBeNull();
    } finally {
      clearPassToken();
      restoreSignedOutLocals();
    }
  });

  test('sends a pass holder resend with the pass token and no card limit line', async () => {
    storePassToken('cs_folded_pass');
    setPassLocals(true);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(foldedToggleResponse('5'))
      .mockResolvedValueOnce(foldedToggleResponse(null));
    vi.stubGlobal('fetch', fetchMock);
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [new File(['x'], 'sections.zip')],
    });
    const form = container.querySelector('form')!;
    try {
      await act(async () => {
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
      });
      await screen.findByRole('button', {
        name: 'Make cards from the inner toggles too',
      });
      expect(
        screen.queryByText(
          /The new deck counts toward your monthly card limit\./
        )
      ).toBeNull();
      await act(async () => {
        screen
          .getByRole('button', {
            name: 'Make cards from the inner toggles too',
          })
          .click();
      });

      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      const resend = fetchMock.mock.calls[1][1] as RequestInit;
      expect(resend.headers).toMatchObject({
        'X-Pass-Token': 'cs_folded_pass',
      });
    } finally {
      clearPassToken();
      restoreSignedOutLocals();
      localStorage.removeItem('promote-nested-toggles');
    }
  });

  test('links to card options when the page kept no file to send again', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '2',
          'X-Folded-Toggle-Count': '1',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(
      await screen.findByText(
        /1 toggle was inside another toggle, so it didn't become a card of its own/
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'Turn on “Nested toggles become their own cards” in card options, then convert the file again',
      })
    ).toHaveAttribute('href', '/card-options?returnTo=/upload');
    expect(
      screen.queryByRole('button', {
        name: 'Make cards from the inner toggles too',
      })
    ).not.toBeInTheDocument();
  });

  test('a signed-out upload with the toggle on sends AI on', async () => {
    const fetchMock = okApkgFetch();
    vi.stubGlobal('fetch', fetchMock);
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    expect(aiFlagFromFetch(fetchMock, '/api/upload/file')).toBe('true');
  });

  test('a signed-out pass holder keeps their stored AI setting even with the flag off', async () => {
    // A pass holder is treated as paying; flag-off must not strip their AI.
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    globalThis.localStorage.setItem('2anki_pass_token', 'cs_pass');
    const fetchMock = okApkgFetch();
    vi.stubGlobal('fetch', fetchMock);
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const form = container.querySelector('form')!;
      await act(async () => {
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
      });
      expect(aiFlagFromFetch(fetchMock, '/api/upload/file')).toBe('true');
    } finally {
      globalThis.localStorage.removeItem('claude-ai-flashcards');
      globalThis.localStorage.removeItem('2anki_pass_token');
    }
  });

  test('a signed-in upload keeps the localStorage AI setting', async () => {
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    mockUseUserLocals.mockReturnValue({
      data: {
        user: { id: 1 },
        locals: { patreon: true, subscriber: false },
        features: {},
      },
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    const fetchMock = okApkgFetch();
    vi.stubGlobal('fetch', fetchMock);
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const form = container.querySelector('form')!;
      await act(async () => {
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
      });
      expect(aiFlagFromFetch(fetchMock, '/api/upload/file')).toBe('true');
    } finally {
      globalThis.localStorage.removeItem('claude-ai-flashcards');
      // Restore a clean signed-out default so later tests don't inherit a
      // signed-in user (mockReset would leave an undefined return).
      mockUseUserLocals.mockReturnValue({
        data: undefined,
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useUserLocals>);
    }
  });

  test('a signed-out Dropbox upload sends AI off despite a leftover key', async () => {
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    (window as unknown as { Dropbox?: unknown }).Dropbox = {
      choose: ({ success }: { success: (files: unknown[]) => void }) => {
        success([
          {
            id: 'id:2',
            name: 'notes.pdf',
            bytes: 100,
            icon: 'page',
            isDir: false,
            link: 'https://dl.dropboxusercontent.com/x/notes.pdf',
            linkType: 'direct',
          },
        ]);
      },
    };
    const fetchMock = okApkgFetch();
    vi.stubGlobal('fetch', fetchMock);
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const button = container.querySelector(
        'button[aria-label="Choose from Dropbox"]'
      ) as HTMLButtonElement;
      await act(async () => {
        button.click();
      });
      await waitFor(() =>
        expect(aiFlagFromFetch(fetchMock, '/api/upload/dropbox')).toBe('false')
      );
      expect(companyFromFetch(fetchMock, '/api/upload/dropbox')).toBe(
        'anthropic'
      );
    } finally {
      delete (window as unknown as { Dropbox?: unknown }).Dropbox;
      process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
      globalThis.localStorage.removeItem('claude-ai-flashcards');
    }
  });

  test('opts the drop zone out of browser translation', () => {
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    expect(container.querySelector('#upload-panel-local')).toHaveAttribute(
      'translate',
      'no'
    );
  });

  test('renders the Google Drive chip enabled when env vars are configured', () => {
    const previousClient = process.env.REACT_APP_GOOGLE_CLIENT_ID;
    const previousKey = process.env.REACT_APP_GOOGLE_API_KEY;
    process.env.REACT_APP_GOOGLE_CLIENT_ID = 'test-client';
    process.env.REACT_APP_GOOGLE_API_KEY = 'AIza' + 'fake-test-key';
    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const chip = within(container).getByRole('button', {
        name: 'Google Drive',
      });
      expect(chip?.hasAttribute('disabled')).toBe(false);
    } finally {
      process.env.REACT_APP_GOOGLE_CLIENT_ID = previousClient;
      process.env.REACT_APP_GOOGLE_API_KEY = previousKey;
    }
  });

  test('renders the Drive shape-hint with its own shapeHint class', () => {
    const previousClient = process.env.REACT_APP_GOOGLE_CLIENT_ID;
    const previousKey = process.env.REACT_APP_GOOGLE_API_KEY;
    process.env.REACT_APP_GOOGLE_CLIENT_ID = 'test-client';
    process.env.REACT_APP_GOOGLE_API_KEY = 'AIza' + 'fake-test-key';
    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const hint = Array.from(
        container.querySelectorAll('#upload-panel-google-drive span')
      ).find((el) => el.textContent?.includes('Docs work best'));
      expect(hint).toBeDefined();
      expect(hint?.className).toMatch(/shapeHint/);
      expect(hint?.className).not.toMatch(/dropHint/);
    } finally {
      process.env.REACT_APP_GOOGLE_CLIENT_ID = previousClient;
      process.env.REACT_APP_GOOGLE_API_KEY = previousKey;
    }
  });

  test('leaves the Google Drive chip out when env vars are missing', () => {
    const previousClient = process.env.REACT_APP_GOOGLE_CLIENT_ID;
    const previousKey = process.env.REACT_APP_GOOGLE_API_KEY;
    process.env.REACT_APP_GOOGLE_CLIENT_ID = '';
    process.env.REACT_APP_GOOGLE_API_KEY = '';
    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      expect(
        within(container).queryByRole('button', { name: 'Google Drive' })
      ).toBeNull();
    } finally {
      process.env.REACT_APP_GOOGLE_CLIENT_ID = previousClient;
      process.env.REACT_APP_GOOGLE_API_KEY = previousKey;
    }
  });
});

type GoogleGlobal = {
  picker?: unknown;
  accounts?: { oauth2?: unknown };
};

function stubGoogleDrivePicked() {
  (window as unknown as { gapi: unknown }).gapi = {
    load: (_lib: string, cb: () => void) => cb(),
  };
  (window as unknown as { google: GoogleGlobal }).google = {
    picker: {
      PickerBuilder: function PickerBuilder() {
        const builder: Record<string, unknown> = {};
        builder.setAppId = vi.fn().mockReturnValue(builder);
        builder.setOAuthToken = vi.fn().mockReturnValue(builder);
        builder.setDeveloperKey = vi.fn().mockReturnValue(builder);
        builder.addView = vi.fn().mockReturnValue(builder);
        builder.setCallback = vi.fn().mockImplementation((cb) => {
          queueMicrotask(() =>
            cb({
              action: 'picked',
              docs: [
                {
                  id: 'd1',
                  name: 'notes.pdf',
                  mimeType: 'application/pdf',
                  iconUrl: '',
                  url: '',
                  sizeBytes: 1000,
                },
              ],
            })
          );
          return builder;
        });
        builder.build = vi.fn().mockReturnValue({ setVisible: vi.fn() });
        return builder;
      },
      ViewId: { DOCS: 'DOCS' },
      Action: { PICKED: 'picked', CANCEL: 'cancel', LOADED: 'loaded' },
      DocsView: function DocsView() {
        return { setIncludeFolders: vi.fn().mockReturnThis() };
      },
    },
    accounts: {
      oauth2: {
        initTokenClient: ({
          callback,
        }: {
          callback: (resp: { access_token?: string }) => void;
        }) => ({
          callback,
          requestAccessToken: () => callback({ access_token: 'tok' }),
        }),
      },
    },
  };
}

describe('UploadForm Google Drive picker interaction', () => {
  const previousClient = process.env.REACT_APP_GOOGLE_CLIENT_ID;
  const previousKey = process.env.REACT_APP_GOOGLE_API_KEY;

  function stubGoogleDriveCancel() {
    (window as unknown as { gapi: unknown }).gapi = {
      load: (_lib: string, cb: () => void) => cb(),
    };
    (window as unknown as { google: GoogleGlobal }).google = {
      picker: {
        PickerBuilder: function PickerBuilder() {
          const builder: Record<string, unknown> = {};
          builder.setAppId = vi.fn().mockReturnValue(builder);
          builder.setOAuthToken = vi.fn().mockReturnValue(builder);
          builder.setDeveloperKey = vi.fn().mockReturnValue(builder);
          builder.addView = vi.fn().mockReturnValue(builder);
          builder.setCallback = vi.fn().mockImplementation((cb) => {
            queueMicrotask(() => cb({ action: 'cancel' }));
            return builder;
          });
          builder.build = vi.fn().mockReturnValue({ setVisible: vi.fn() });
          return builder;
        },
        ViewId: { DOCS: 'DOCS' },
        Action: { PICKED: 'picked', CANCEL: 'cancel', LOADED: 'loaded' },
        DocsView: function DocsView() {
          return { setIncludeFolders: vi.fn().mockReturnThis() };
        },
      },
      accounts: {
        oauth2: {
          initTokenClient: ({
            callback,
          }: {
            callback: (resp: { access_token?: string }) => void;
          }) => ({
            callback,
            requestAccessToken: () => callback({ access_token: 'tok' }),
          }),
        },
      },
    };
  }

  beforeEach(() => {
    process.env.REACT_APP_GOOGLE_CLIENT_ID = 'test-client';
    process.env.REACT_APP_GOOGLE_API_KEY = 'AIza' + 'fake-test-key';
  });

  afterEach(() => {
    process.env.REACT_APP_GOOGLE_CLIENT_ID = previousClient;
    process.env.REACT_APP_GOOGLE_API_KEY = previousKey;
    delete (window as unknown as { gapi?: unknown }).gapi;
    delete (window as unknown as { google?: GoogleGlobal }).google;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('scrolls to the top before opening the picker and restores focus to the button once it settles', async () => {
    stubGoogleDriveCancel();
    const scrollToSpy = vi.fn();
    vi.stubGlobal('scrollTo', scrollToSpy);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );

    fireEvent.click(
      within(container).getByRole('button', { name: 'Google Drive' })
    );
    const driveButton = await screen.findByRole('button', {
      name: 'Choose from Google Drive',
    });

    fireEvent.click(driveButton);

    expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });

    await waitFor(() => expect(driveButton).toHaveFocus());
  });

  it('never sends a leftover pdf-page-range on the Drive upload', async () => {
    stubGoogleDrivePicked();
    vi.stubGlobal('scrollTo', vi.fn());
    const fetchMock = vi.fn().mockResolvedValue({
      redirected: false,
      status: 200,
      headers: new Headers({
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="deck.apkg"',
        'X-Card-Count': '3',
      }),
      blob: () => Promise.resolve(new Blob(['fake'])),
    });
    vi.stubGlobal('fetch', fetchMock);
    globalThis.localStorage.setItem('pdf-page-range', '2-4');

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    fireEvent.click(
      within(container).getByRole('button', { name: 'Google Drive' })
    );
    const driveButton = await screen.findByRole('button', {
      name: 'Choose from Google Drive',
    });
    fireEvent.click(driveButton);

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.find(
          (call) => call[0] === '/api/upload/google_drive'
        )
      ).toBeDefined()
    );
    const driveCall = fetchMock.mock.calls.find(
      (call) => call[0] === '/api/upload/google_drive'
    )!;
    const body = driveCall[1].body as FormData;
    expect(body.get('pdf-page-range')).toBeNull();
  });

  it('offers no remake with the gift for a Drive file, whose bytes never reach the browser to send again', async () => {
    stubGoogleDrivePicked();
    vi.stubGlobal('scrollTo', vi.fn());
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
    const freeAccount = {
      user: { id: 8, email: 'free@example.com' },
      locals: { owner: 8, patreon: false, subscriber: false },
      features: {},
    };
    mockUseUserLocals.mockReturnValue({
      data: freeAccount,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn().mockResolvedValue({
        data: freeAccount,
        status: 'success',
        isError: false,
      }),
    } as unknown as ReturnType<typeof useUserLocals>);
    mockUseCardUsage.mockReturnValue({
      cards_used: 10,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    const fetchMock = vi.fn((url: string) =>
      url === '/api/upload/google_drive'
        ? Promise.resolve({
            redirected: false,
            status: 200,
            headers: new Headers({
              'Content-Type': 'application/octet-stream',
              'File-Name': encodeURIComponent('notes.apkg'),
              'X-Card-Count': '64',
              'X-Claude-Eligible': '1',
            }),
            blob: () => Promise.resolve(new Blob(['apkg'])),
          })
        : Promise.resolve(new Response(null, { status: 204 }))
    );
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData([...AI_GIFT_QUERY_KEY, true], {
      state: 'claimed',
      credits: 100,
      expiresAt: '2099-11-27T12:00:00.000Z',
      feedbackDue: false,
      inUse: false,
      claudeDefaultForPdf: true,
      aiBudgetAvailable: true,
    });
    try {
      const { container } = render(
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <UploadForm setErrorMessage={vi.fn()} />
          </QueryClientProvider>
        </MemoryRouter>
      );
      fireEvent.click(
        within(container).getByRole('button', { name: 'Google Drive' })
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Choose from Google Drive' })
      );

      await waitFor(() =>
        expect(
          fetchMock.mock.calls.some(
            ([url]) => url === '/api/upload/google_drive'
          )
        ).toBe(true)
      );
      expect(
        (await screen.findAllByText('Your deck is ready: 64 cards.')).length
      ).toBeGreaterThan(0);
      expect(
        screen.queryByText(
          'AI can write this deck from the same file, free with your gift credits.'
        )
      ).toBeNull();
    } finally {
      mockUseUserLocals.mockReturnValue({
        data: undefined,
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useUserLocals>);
      mockUseCardUsage.mockReturnValue(null);
    }
  });

  it('ignores a folder dropped while a Drive import converts and shows the Drive deck', async () => {
    stubGoogleDrivePicked();
    vi.stubGlobal('scrollTo', vi.fn());
    let answerDrive: (response: unknown) => void = () => {};
    const fetchMock = vi.fn((url: string) =>
      url === '/api/upload/google_drive'
        ? new Promise((resolve) => {
            answerDrive = resolve;
          })
        : Promise.resolve(new Response(null, { status: 204 }))
    );
    vi.stubGlobal('fetch', fetchMock);
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    fireEvent.click(
      within(container).getByRole('button', { name: 'Google Drive' })
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Choose from Google Drive' })
    );
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(
          ([url]) => url === '/api/upload/google_drive'
        )
      ).toHaveLength(1)
    );
    await act(async () => {});
    const folder = {
      isFile: false,
      isDirectory: true,
      name: 'notes',
      fullPath: '/notes',
      createReader: () => ({
        readEntries: (resolve: (batch: unknown[]) => void) => resolve([]),
      }),
    };
    const folderDrop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(folderDrop, 'dataTransfer', {
      value: { items: [{ webkitGetAsEntry: () => folder }], files: [] },
    });
    await act(async () => {
      document.body.dispatchEvent(folderDrop);
    });
    await act(async () => {
      answerDrive({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '3',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      });
    });

    await waitFor(() =>
      expect(
        container.querySelector('output[aria-live="polite"]')?.textContent
      ).toBe('Your deck is ready: 3 cards.')
    );
    expect(folderDrop.defaultPrevented).toBe(true);
    expect(vi.mocked(track)).not.toHaveBeenCalledWith('folder_upload_packaged');
    expect(
      fetchMock.mock.calls.filter(([url]) => url === '/api/upload/file')
    ).toEqual([]);
  });

  it('offers a card options link for a Drive deck with folded toggles, since the page holds no bytes', async () => {
    stubGoogleDrivePicked();
    vi.stubGlobal('scrollTo', vi.fn());
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '2',
          'X-Folded-Toggle-Count': '3',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    fireEvent.click(
      within(container).getByRole('button', { name: 'Google Drive' })
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Choose from Google Drive' })
    );

    expect(
      await screen.findByRole('link', {
        name: /in card options, then convert the file again/,
      })
    ).toHaveAttribute('href', '/card-options?returnTo=/upload');
    expect(
      screen.queryByRole('button', {
        name: 'Make cards from the inner toggles too',
      })
    ).toBeNull();
  });

  it('drops the kept-deck notice for a Drive deck made after a kept pass upload', async () => {
    mockUseUserLocals.mockReturnValue({
      data: {
        user: null,
        locals: {},
        features: { kiUI: false },
      },
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    stubGoogleDrivePicked();
    vi.stubGlobal('scrollTo', vi.fn());
    const fetchMock = vi.fn().mockResolvedValue({
      redirected: false,
      status: 200,
      headers: new Headers({
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="deck.apkg"',
        'X-Card-Count': '3',
      }),
      blob: () => Promise.resolve(new Blob(['fake'])),
    });
    vi.stubGlobal('fetch', fetchMock);
    installLastDeckStoreForTests(createMemoryLastDeckStore(), 'lasting');
    globalThis.localStorage.setItem('2anki_pass_token', 'cs_kept_then_drive');
    document.cookie = 'anon_id=anon-kept';

    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      await act(async () => {
        container
          .querySelector('form')!
          .dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true })
          );
      });
      expect(
        await screen.findByText(
          'Sign up before you close this browser to add your latest deck to My decks'
        )
      ).toBeInTheDocument();
      fireEvent.click(
        screen.getByRole('button', { name: 'Make another deck' })
      );

      fireEvent.click(
        within(container).getByRole('button', { name: 'Google Drive' })
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Choose from Google Drive' })
      );

      expect(
        await screen.findByText('This deck lives only on this device')
      ).toBeInTheDocument();
      expect(
        screen.queryByText(
          'Sign up before you close this browser to add your latest deck to My decks'
        )
      ).not.toBeInTheDocument();
    } finally {
      document.cookie = 'anon_id=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
      globalThis.localStorage.removeItem('2anki_pass_token');
      mockUseUserLocals.mockReturnValue({
        data: undefined,
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useUserLocals>);
    }
  });

  it('keeps the notice true to each deck when a pass upload body read fails and a Drive deck follows', async () => {
    mockUseUserLocals.mockReturnValue({
      data: {
        user: null,
        locals: {},
        features: { kiUI: false },
      },
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    const previousImpl = mockGet2ankiApi.getMockImplementation();
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
      getUploads: vi.fn().mockResolvedValue([]),
      getCheckoutPrices: vi.fn().mockResolvedValue(null),
      getHeldDeck: vi.fn().mockResolvedValue(null),
      getAnonymousRecoveredDeck: vi
        .fn()
        .mockResolvedValue(new Blob(['recovered'])),
    } as unknown as ReturnType<typeof get2ankiApi>);
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:recovered');
    stubGoogleDrivePicked();
    vi.stubGlobal('scrollTo', vi.fn());
    const deckHeaders = () =>
      new Headers({
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="deck.apkg"',
        'X-Card-Count': '3',
      });
    const fetchMock = vi.fn().mockImplementation(async (url: string) => ({
      redirected: false,
      status: 200,
      headers: deckHeaders(),
      blob:
        url === '/api/upload/file'
          ? () => Promise.reject(new TypeError('network error'))
          : () => Promise.resolve(new Blob(['fake'])),
    }));
    vi.stubGlobal('fetch', fetchMock);
    installLastDeckStoreForTests(createMemoryLastDeckStore(), 'lasting');
    globalThis.localStorage.setItem('2anki_pass_token', 'cs_body_lost');
    document.cookie = 'anon_id=anon-body-lost';

    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const fileInput = container.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement;
      Object.defineProperty(fileInput, 'files', {
        value: [new File(['x'], 'biochem.pdf', { type: 'application/pdf' })],
        configurable: true,
      });
      fileInput.removeAttribute('required');
      await act(async () => {
        container
          .querySelector('form')!
          .dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true })
          );
      });
      expect(
        await screen.findByText(
          'Sign up before you close this browser to add your latest deck to My decks'
        )
      ).toBeInTheDocument();
      fireEvent.click(
        screen.getByRole('button', { name: 'Make another deck' })
      );

      fireEvent.click(
        within(container).getByRole('button', { name: 'Google Drive' })
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Choose from Google Drive' })
      );

      await waitFor(() =>
        expect(
          fetchMock.mock.calls.filter(
            ([url]) => url === '/api/upload/google_drive'
          )
        ).toHaveLength(1)
      );
      expect(
        await screen.findByText('This deck lives only on this device')
      ).toBeInTheDocument();
      expect(
        screen.queryByText(
          'Sign up before you close this browser to add your latest deck to My decks'
        )
      ).not.toBeInTheDocument();
    } finally {
      document.cookie = 'anon_id=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
      globalThis.localStorage.removeItem('2anki_pass_token');
      mockGet2ankiApi.mockReset();
      if (previousImpl) mockGet2ankiApi.mockImplementation(previousImpl);
      mockUseUserLocals.mockReturnValue({
        data: undefined,
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useUserLocals>);
    }
  });

  it('keeps the card count when a signed-out Drive import hits the anonymous limit with pass-first on', async () => {
    mockUseUserLocals.mockReturnValue({
      data: {
        user: null,
        locals: {},
        features: { kiUI: false, limitWallPassFirst: true },
      },
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    stubGoogleDrivePicked();
    vi.stubGlobal('scrollTo', vi.fn());
    const locationStub = { href: '', origin: 'http://localhost' } as Location;
    vi.stubGlobal('location', locationStub);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: true,
        url: 'http://localhost/limit?kind=anonymous&cards=184',
        status: 200,
        headers: new Headers({}),
        blob: () => Promise.resolve(new Blob([])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    fireEvent.click(
      within(container).getByRole('button', { name: 'Google Drive' })
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Choose from Google Drive' })
    );

    await waitFor(() => {
      expect(locationStub.href).toBe('/limit?kind=anonymous&cards=184');
    });
  });

  it('offers both passes, Day Pass first, when a signed-in Drive import hits the card limit', async () => {
    mockUseUserLocals.mockReturnValue({
      data: {
        user: { id: 7, email: 'test@example.com' },
        locals: { owner: 7 },
        features: { kiUI: false },
      },
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    stubGoogleDrivePicked();
    vi.stubGlobal('scrollTo', vi.fn());
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: true,
        url: 'http://localhost/limit?kind=card_count',
        status: 200,
        headers: new Headers({}),
        blob: () => Promise.resolve(new Blob([])),
      })
    );

    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      fireEvent.click(
        within(container).getByRole('button', { name: 'Google Drive' })
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Choose from Google Drive' })
      );

      const day = await screen.findByRole('button', { name: /Get Day Pass/ });
      const semester = screen.getByRole('button', {
        name: /Get Semester Pass/,
      });
      expect(
        day.compareDocumentPosition(semester) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    } finally {
      mockUseUserLocals.mockReturnValue({
        data: undefined,
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useUserLocals>);
    }
  });

  it('says how many cards were made and when the limit resets when a signed-in Drive import hits the card limit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T09:00:00.000Z'));
    mockUseUserLocals.mockReturnValue({
      data: {
        user: { id: 7, email: 'test@example.com' },
        locals: { owner: 7 },
        features: { kiUI: false },
      },
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    stubGoogleDrivePicked();
    vi.stubGlobal('scrollTo', vi.fn());
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: true,
        url: 'http://localhost/limit?kind=card_count&used=100&limit=100&reset_on=2026-12-01T00%3A00%3A00.000Z',
        status: 200,
        headers: new Headers({}),
        blob: () => Promise.resolve(new Blob([])),
      })
    );

    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      fireEvent.click(
        within(container).getByRole('button', { name: 'Google Drive' })
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Choose from Google Drive' })
      );

      expect(
        await screen.findByText("You've used your 100 free cards this month.", {
          selector: 'p',
        })
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          "You've made 100 of 100. The limit resets on 1 December 2026. A plan lets you convert more now."
        )
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
      mockUseUserLocals.mockReturnValue({
        data: undefined,
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useUserLocals>);
    }
  });

  it('sends AI off on a signed-out Drive upload despite a leftover localStorage key', async () => {
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    stubGoogleDrivePicked();
    vi.stubGlobal('scrollTo', vi.fn());
    const fetchMock = okApkgFetch();
    vi.stubGlobal('fetch', fetchMock);
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      fireEvent.click(
        within(container).getByRole('button', { name: 'Google Drive' })
      );
      const driveButton = await screen.findByRole('button', {
        name: 'Choose from Google Drive',
      });
      fireEvent.click(driveButton);
      await waitFor(() =>
        expect(aiFlagFromFetch(fetchMock, '/api/upload/google_drive')).toBe(
          'false'
        )
      );
      expect(companyFromFetch(fetchMock, '/api/upload/google_drive')).toBe(
        'anthropic'
      );
    } finally {
      globalThis.localStorage.removeItem('claude-ai-flashcards');
    }
  });

  it('says what a Drive PDF made, without asking first', async () => {
    stubGoogleDrivePicked();
    vi.stubGlobal('scrollTo', vi.fn());
    const fetchMock = vi.fn().mockResolvedValue({
      redirected: false,
      status: 200,
      headers: new Headers({
        'Content-Type': 'application/octet-stream',
        'X-Card-Count': '7',
        'X-Pdf-Fallback': 'pairs',
      }),
      blob: () => Promise.resolve(new Blob(['apkg'])),
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    fireEvent.click(
      within(container).getByRole('button', { name: 'Google Drive' })
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Choose from Google Drive' })
    );

    expect(
      await screen.findByText(
        'Every 2 pages became 1 card, as pictures of the pages.'
      )
    ).toBeInTheDocument();
    const driveCall = fetchMock.mock.calls.find(
      (call) => call[0] === '/api/upload/google_drive'
    )!;
    expect((driveCall[1].body as FormData).get('pdf-fallback')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Two pages per card' })
    ).toBeNull();
  });
});

describe('UploadForm analytics events', () => {
  beforeEach(() => {
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    mockUseUserLocals.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
  });

  afterEach(() => {
    delete (globalThis as AnalyticsGlobals).gtag;
    delete (globalThis as AnalyticsGlobals).hj;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('fires upload_started when the form is submitted', async () => {
    const gtag = (globalThis as AnalyticsGlobals).gtag!;

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '5',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(gtag).toHaveBeenCalledWith('event', 'upload_started');
  });

  it('records upload_submitted with the file type and size bucket, never the name', async () => {
    const { track } = await import('../../../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => new Promise(() => {}))
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const notes = new File(['# notes'], 'Private Lecture Notes.md');
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [notes],
      configurable: true,
    });
    input.removeAttribute('required');
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
    });

    expect(trackMock).toHaveBeenCalledWith('upload_submitted', {
      input_format: 'md',
      size_bucket: '<1MB',
      file_count: 1,
      trigger: 'submit',
      retry: false,
    });
    expect(JSON.stringify(trackMock.mock.calls)).not.toContain(
      'Private Lecture Notes'
    );
  });

  it('does not fire the DB-backed upload_started track on file submit (server owns it)', async () => {
    const { track } = await import('../../../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '5',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    const startedCalls = trackMock.mock.calls.filter(
      ([name]) => name === 'upload_started'
    );
    expect(startedCalls).toHaveLength(0);
  });

  it('does not fire the DB-backed upload_started track when Dropbox chooser returns a file', async () => {
    const { track } = await import('../../../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    (window as unknown as { Dropbox?: unknown }).Dropbox = {
      choose: ({ success }: { success: (files: unknown[]) => void }) => {
        success([
          {
            id: 'id:2',
            name: 'notes.pdf',
            bytes: 100,
            icon: 'page',
            isDir: false,
            link: 'https://dl.dropboxusercontent.com/x/notes.pdf',
            linkType: 'direct',
          },
        ]);
      },
    };
    const fetchMock = vi.fn().mockResolvedValue({
      redirected: false,
      status: 200,
      headers: new Headers({
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="deck.apkg"',
        'X-Card-Count': '3',
      }),
      blob: () => Promise.resolve(new Blob(['fake'])),
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const button = container.querySelector(
      'button[aria-label="Choose from Dropbox"]'
    ) as HTMLButtonElement;
    await act(async () => {
      button.click();
    });

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.find((call) => call[0] === '/api/upload/dropbox')
      ).toBeDefined()
    );

    const startedCalls = trackMock.mock.calls.filter(
      ([name]) => name === 'upload_started'
    );
    expect(startedCalls).toHaveLength(0);

    delete (window as unknown as { Dropbox?: unknown }).Dropbox;
    process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
  });

  it('fires upload_cancelled once on pagehide while a conversion is in flight', async () => {
    const { track } = await import('../../../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => new Promise(() => {}))
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await act(async () => {
      globalThis.dispatchEvent(new Event('pagehide'));
      globalThis.dispatchEvent(new Event('pagehide'));
    });

    const cancelledCalls = trackMock.mock.calls.filter(
      ([name]) => name === 'upload_cancelled'
    );
    expect(cancelledCalls).toHaveLength(1);
    expect(cancelledCalls[0][1]).toEqual({ stage: 'converting' });
  });

  it('tells the page its upload zone is idle, busy while converting, and gone once unmounted', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => new Promise(() => {}))
    );

    const { container, unmount } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    expect(readUploadZoneActivity()).toBe('idle');

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    expect(readUploadZoneActivity()).toBe('busy');

    unmount();
    expect(readUploadZoneActivity()).toBe('absent');
  });

  async function submitAndGetHarness(response: Record<string, unknown>) {
    const { track } = await import('../../../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    const locationStub = { href: '', origin: 'http://localhost' } as Location;
    vi.stubGlobal('location', locationStub);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    const cancelCount = () =>
      trackMock.mock.calls.filter(([name]) => name === 'upload_cancelled')
        .length;
    return { locationStub, cancelCount };
  }

  const asyncJobAccepted = {
    redirected: false,
    status: 202,
    url: 'http://localhost/api/upload/file',
    headers: new Headers(),
  };

  it('does not fire upload_cancelled when the async job path redirects to downloads', async () => {
    const { locationStub, cancelCount } =
      await submitAndGetHarness(asyncJobAccepted);

    expect(locationStub.href).toBe('/downloads?started=1');

    await act(async () => {
      globalThis.dispatchEvent(new Event('pagehide'));
    });

    expect(cancelCount()).toBe(0);
  });

  it('follows a non-limit server redirect and does not count it as a cancel', async () => {
    const { locationStub, cancelCount } = await submitAndGetHarness({
      redirected: true,
      status: 200,
      url: 'http://localhost/upload',
      headers: new Headers(),
    });

    expect(locationStub.href).toBe('http://localhost/upload');

    await act(async () => {
      globalThis.dispatchEvent(new Event('pagehide'));
    });

    expect(cancelCount()).toBe(0);
  });

  it('stays silent when a completed conversion is restored from bfcache', async () => {
    const { cancelCount } = await submitAndGetHarness(asyncJobAccepted);

    await act(async () => {
      globalThis.dispatchEvent(new Event('pagehide'));
      globalThis.dispatchEvent(
        new PageTransitionEvent('pageshow', { persisted: true })
      );
      globalThis.dispatchEvent(new Event('pagehide'));
    });

    expect(cancelCount()).toBe(0);
  });

  it('does not fire upload_cancelled on pagehide when no conversion is in flight', async () => {
    const { track } = await import('../../../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    await act(async () => {
      globalThis.dispatchEvent(new Event('pagehide'));
    });

    const cancelledCalls = trackMock.mock.calls.filter(
      ([name]) => name === 'upload_cancelled'
    );
    expect(cancelledCalls).toHaveLength(0);
  });

  it('does not fire conversion_success on a successful conversion with cards', async () => {
    const gtag = (globalThis as AnalyticsGlobals).gtag!;

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '5',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(gtag).not.toHaveBeenCalledWith('event', 'conversion_success');
  });

  it('shows the AI credits used when the X-Credits-Used header is present', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '5',
          'X-Credits-Used': '88',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(
      screen.getByText('This deck used 88 AI credits.')
    ).toBeInTheDocument();
  });

  it('shows no AI-credits line when the X-Credits-Used header is absent', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '5',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(screen.queryByText(/AI credit/)).toBeNull();
  });

  it('shows the structure-rescue notice when the X-Structure-Rescued header is present', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '5',
          'X-Structure-Rescued': 'heading',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(
      screen.getByText(/Cards built from the headings/)
    ).toBeInTheDocument();
    expect(track).toHaveBeenCalledWith('structure_rescued_notice_shown', {
      rule: 'heading',
      source: 'upload',
    });
  });

  it('does not show the structure-rescue notice on a normal conversion', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '5',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(screen.queryByText(/Cards built from the/)).toBeNull();
  });

  it('offers no rescue buttons when a Dropbox file makes no cards', async () => {
    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    (window as unknown as { Dropbox?: unknown }).Dropbox = {
      choose: ({ success }: { success: (files: unknown[]) => void }) => {
        success([
          {
            id: 'id:1',
            name: 'prose.html',
            bytes: 200,
            icon: 'page_white',
            isDir: false,
            link: 'https://dl.dropboxusercontent.com/x/prose.html',
            linkType: 'direct',
          },
        ]);
      },
    };
    const jsonBody = {
      code: 'empty_export',
      message: 'No cards were found in this file.',
      filename: 'prose.html',
      docsLink: '/documentation/help/common-problems',
      empty_reason: 'no_toggles',
      rescue: [{ rule: 'heading', cards: 2 }],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(jsonBody) }),
        json: () => Promise.resolve(jsonBody),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const chooser = Array.from(container.querySelectorAll('button')).find((b) =>
      /dropbox/i.test(b.textContent ?? '')
    );
    expect(chooser).toBeDefined();
    await act(async () => {
      chooser!.click();
    });

    await waitFor(() => {
      expect(container.querySelector('[class*="emptyTitle"]')).not.toBeNull();
    });
    expect(container.querySelector('[class*="rescueButton"]')).toBeNull();
    process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
  });

  it('posts to /api/upload/dropbox when the chooser returns a file', async () => {
    globalThis.localStorage.setItem('deckName', 'Pharmacology');
    globalThis.localStorage.setItem('2anki_pass_token', 'cs_not_a_setting');
    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    (window as unknown as { Dropbox?: unknown }).Dropbox = {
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
    const fetchMock = vi.fn().mockResolvedValue({
      redirected: false,
      status: 200,
      headers: new Headers({
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="deck.apkg"',
        'X-Card-Count': '7',
      }),
      blob: () => Promise.resolve(new Blob(['fake'])),
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const button = container.querySelector(
      'button[aria-label="Choose from Dropbox"]'
    ) as HTMLButtonElement;
    expect(button).not.toBeNull();
    await act(async () => {
      button.click();
    });
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.find((call) => call[0] === '/api/upload/dropbox')
      ).toBeDefined()
    );
    const dropboxCall = fetchMock.mock.calls.find(
      (call) => call[0] === '/api/upload/dropbox'
    )!;
    expect(dropboxCall[1]).toEqual(expect.objectContaining({ method: 'post' }));
    const body = dropboxCall[1].body as FormData;
    expect(JSON.parse(body.get('files') as string)).toEqual([
      expect.objectContaining({ name: 'pharm.pdf', linkType: 'direct' }),
    ]);
    expect(body.get('deckName')).toBe('Pharmacology');
    expect(body.has('2anki_pass_token')).toBe(false);

    delete (window as unknown as { Dropbox?: unknown }).Dropbox;
    globalThis.localStorage.removeItem('deckName');
    globalThis.localStorage.removeItem('2anki_pass_token');
    process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
  });

  it('takes a Dropbox import to the ready screen with the deck name and Download deck', async () => {
    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    (window as unknown as { Dropbox?: unknown }).Dropbox = {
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
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'File-Name': encodeURIComponent('Pharmacology.apkg'),
          'X-Card-Count': '7',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await act(async () => {
      (
        container.querySelector(
          'button[aria-label="Choose from Dropbox"]'
        ) as HTMLButtonElement
      ).click();
    });

    expect(await screen.findByText('Your deck is ready')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Pharmacology' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download deck' })).toHaveClass(
      formStyles.downloadButton
    );

    delete (window as unknown as { Dropbox?: unknown }).Dropbox;
    process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
  });

  it('shows the local panel and hides the Dropbox panel by default', () => {
    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const localPanel = container.querySelector('#upload-panel-local')!;
    const dropboxPanel = container.querySelector('#upload-panel-dropbox')!;
    expect(localPanel.getAttribute('aria-hidden')).toBe('false');
    expect(dropboxPanel.getAttribute('aria-hidden')).toBe('true');
    process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
  });

  it('reveals the Dropbox panel and hides the local panel when the Dropbox chip is clicked', async () => {
    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const dropboxChip = within(container).getByRole('button', {
      name: 'Dropbox',
    });
    expect(dropboxChip).toBeTruthy();
    await act(async () => {
      dropboxChip.click();
    });
    const localPanel = container.querySelector('#upload-panel-local')!;
    const dropboxPanel = container.querySelector('#upload-panel-dropbox')!;
    expect(localPanel.getAttribute('aria-hidden')).toBe('true');
    expect(dropboxPanel.getAttribute('aria-hidden')).toBe('false');
    process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
  });

  it('keeps the same file input mounted across a chip switch round-trip', async () => {
    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const before = container.querySelector('input#pakker');
    const dropboxChip = within(container).getByRole('button', {
      name: 'Dropbox',
    });
    await act(async () => {
      dropboxChip.click();
    });
    await act(async () => {
      dropboxChip.click();
    });
    const after = container.querySelector('input#pakker');
    expect(after).toBe(before);
    process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
  });

  it('shows a "Change source" button inside the Dropbox panel after selecting Dropbox', async () => {
    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const dropboxChip = within(container).getByRole('button', {
      name: 'Dropbox',
    });
    await act(async () => {
      dropboxChip.click();
    });
    const changeBtn = container.querySelector(
      'button[aria-label="Change upload source"]'
    );
    expect(changeBtn).not.toBeNull();
    process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
  });

  it('tells the page the zone is busy while the Dropbox source is chosen, and idle back on the local one', async () => {
    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    expect(readUploadZoneActivity()).toBe('idle');

    await act(async () => {
      within(container).getByRole('button', { name: 'Dropbox' }).click();
    });
    expect(readUploadZoneActivity()).toBe('busy');

    await act(async () => {
      (
        container.querySelector(
          'button[aria-label="Change upload source"]'
        ) as HTMLButtonElement
      ).click();
    });
    expect(readUploadZoneActivity()).toBe('idle');
    process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
  });

  it('clicking "Change source" in the Dropbox panel returns to the local panel', async () => {
    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const dropboxChip = within(container).getByRole('button', {
      name: 'Dropbox',
    });
    await act(async () => {
      dropboxChip.click();
    });
    const changeBtn = container.querySelector(
      'button[aria-label="Change upload source"]'
    ) as HTMLButtonElement;
    await act(async () => {
      changeBtn.click();
    });
    const localPanel = container.querySelector('#upload-panel-local')!;
    const dropboxPanel = container.querySelector('#upload-panel-dropbox')!;
    expect(localPanel.getAttribute('aria-hidden')).toBe('false');
    expect(dropboxPanel.getAttribute('aria-hidden')).toBe('true');
    process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
  });

  it('does not fire conversion_success when the deck is empty', async () => {
    const gtag = (globalThis as AnalyticsGlobals).gtag!;

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'X-Card-Count': '0',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(gtag).not.toHaveBeenCalledWith('event', 'conversion_success');
  });

  it('shows the inline chat toggle in the error state instead of a deep-link', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        text: () => Promise.resolve('Bad request'),
        headers: new Headers({ 'Content-Type': 'text/plain' }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      const toggle = container.querySelector(
        'button[aria-controls="error-state-chat-panel"]'
      );
      expect(toggle).not.toBeNull();
      expect(toggle?.textContent).toContain('Talk it through instead');
    });
    expect(container.querySelector('a[href*="/chat?from=upload"]')).toBeNull();
  });

  it('fires upload_error_chat_shown once when the error state mounts', async () => {
    const { track } = await import('../../../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        text: () => Promise.resolve('Bad request'),
        headers: new Headers({ 'Content-Type': 'text/plain' }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      expect(
        container.querySelector(
          'button[aria-controls="error-state-chat-panel"]'
        )
      ).not.toBeNull();
    });

    const chatShownCalls = trackMock.mock.calls.filter(
      ([name]) => name === 'upload_error_chat_shown'
    );
    expect(chatShownCalls).toHaveLength(1);
  });

  it('fires upload_error_chat_engaged on first expand of the inline panel', async () => {
    const { track } = await import('../../../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        text: () => Promise.resolve('Bad request'),
        headers: new Headers({ 'Content-Type': 'text/plain' }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      expect(
        container.querySelector(
          'button[aria-controls="error-state-chat-panel"]'
        )
      ).not.toBeNull();
    });

    const toggle = container.querySelector(
      'button[aria-controls="error-state-chat-panel"]'
    ) as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(toggle);
    });
    await act(async () => {
      fireEvent.click(toggle);
    });

    const engagedCalls = trackMock.mock.calls.filter(
      ([name]) => name === 'upload_error_chat_engaged'
    );
    expect(engagedCalls).toHaveLength(1);
  });

  it.each([
    {
      state: 'error',
      response: new Response('Bad request', {
        status: 400,
        headers: { 'Content-Type': 'text/plain' },
      }),
      panelId: 'error-state-chat-panel',
    },
    {
      state: 'empty-deck',
      response: {
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'X-Card-Count': '0',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      },
      panelId: 'empty-deck-chat-panel',
    },
  ])(
    'keeps the file name out of the $state chat labels',
    async ({ response, panelId }) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const fileInput = container.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement;
      Object.defineProperty(fileInput, 'files', {
        value: [
          new File(['<p>x</p>'], 'synthetic-notes.html', { type: 'text/html' }),
        ],
        configurable: true,
      });
      await act(async () => {
        container
          .querySelector('form')!
          .dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true })
          );
      });

      const toggle = await waitFor(() => {
        const found = container.querySelector(
          `button[aria-controls="${panelId}"]`
        );
        expect(found).not.toBeNull();
        return found as HTMLButtonElement;
      });
      await act(async () => {
        fireEvent.click(toggle);
      });

      const panel = container.querySelector(`#${panelId}`);
      expect(panel?.getAttribute('aria-label')).toBe(
        'Talk to the AI about this file'
      );
      expect(
        screen
          .getAllByText('synthetic-notes.html')[0]
          .closest('[data-hj-suppress]')
      ).not.toBeNull();
      expect(
        container.querySelector(
          '[title*="synthetic"], [aria-label*="synthetic"], [alt*="synthetic"]'
        )
      ).toBeNull();
    }
  );

  it('shows the inline chat toggle in the empty-deck state', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'X-Card-Count': '0',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      const toggle = container.querySelector('button[aria-expanded]');
      expect(toggle).not.toBeNull();
      expect(toggle?.textContent).toContain('Ask AI about this file');
      expect(toggle?.getAttribute('aria-controls')).toBe(
        'empty-deck-chat-panel'
      );
    });
  });

  it('fires upload_empty_deck_chat_shown once when the empty-deck state mounts', async () => {
    const { track } = await import('../../../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'X-Card-Count': '0',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      expect(container.querySelector('button[aria-expanded]')).not.toBeNull();
    });

    const shownCalls = trackMock.mock.calls.filter(
      ([name]) => name === 'upload_empty_deck_chat_shown'
    );
    expect(shownCalls).toHaveLength(1);
  });

  it('fires upload_empty_deck_chat_engaged on first expand', async () => {
    const { track } = await import('../../../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'X-Card-Count': '0',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      expect(container.querySelector('button[aria-expanded]')).not.toBeNull();
    });

    const toggle = container.querySelector(
      'button[aria-expanded]'
    ) as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(toggle);
    });
    await act(async () => {
      fireEvent.click(toggle);
    });

    const engagedCalls = trackMock.mock.calls.filter(
      ([name]) => name === 'upload_empty_deck_chat_engaged'
    );
    expect(engagedCalls).toHaveLength(1);

    const panel = container.querySelector('#empty-deck-chat-panel');
    expect(
      panel === null ||
        panel.getAttribute('aria-label') === 'Talk to the AI about this file'
    ).toBe(true);
  });

  it('shows per-code copy for too_large errors', async () => {
    const jsonBody = { code: 'too_large', message: 'original server message' };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(jsonBody) }),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      const errorBody = container.querySelector('[class*="errorBody"]');
      expect(errorBody?.textContent).toMatch(/too large/i);
    });
  });

  it('shows per-code copy for unsupported_format errors', async () => {
    const jsonBody = {
      code: 'unsupported_format',
      message: 'original server message',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(jsonBody) }),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      const errorBody = container.querySelector('[class*="errorBody"]');
      expect(errorBody?.textContent).toMatch(/file type/i);
    });
  });

  it('names the throwaway address with links to the account and the plans when a photo is refused for it', async () => {
    const jsonBody = {
      code: 'disposable_email',
      message:
        "Free photos aren't available on a throwaway email address. Change your email to get them, or see the plans.",
      used: 0,
      limit: 0,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 429,
        clone: () => ({ json: () => Promise.resolve(jsonBody) }),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      const errorBody = container.querySelector('[class*="errorBody"]');
      expect(errorBody?.textContent).toBe(
        "Free photos aren't available on a throwaway email address. Change your email to get them, or see the plans."
      );
    });
    expect(
      screen.getByRole('link', { name: 'Change your email' })
    ).toHaveAttribute('href', '/account');
    expect(screen.getByRole('link', { name: 'see the plans' })).toHaveAttribute(
      'href',
      '/pricing/?from=photo'
    );
  });

  it('hands a finished deck to Print and CSV, and keeps choosing another file as a quiet option', async () => {
    const jsonBody = {
      code: 'unsupported_format',
      message: 'This file is already an Anki deck.',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(jsonBody) }),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      expect(container.textContent).toMatch(
        /This is already a finished Anki deck/
      );
    });

    expect(
      screen.getByRole('button', { name: 'Print it as a PDF' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Export it to CSV' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Choose a different file' })
    ).toBeInTheDocument();
    expect(container.querySelector('a[href="/transform"]')).toBeNull();
  });

  it.each([
    ['Print it as a PDF', '/print', '/print/', 'print'],
    [
      'Export it to CSV',
      '/convert/apkg-to-csv',
      '/convert/apkg-to-csv/',
      'csv',
    ],
  ])(
    'takes the same deck file to %s at its final URL without choosing it again',
    async (button, route, finalPath, tool) => {
      const jsonBody = {
        code: 'unsupported_format',
        message: 'This file is already an Anki deck.',
      };
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          redirected: false,
          status: 400,
          clone: () => ({ json: () => Promise.resolve(jsonBody) }),
          text: () => Promise.resolve(JSON.stringify(jsonBody)),
          headers: new Headers({ 'Content-Type': 'application/json' }),
        })
      );
      let handedOff: unknown = null;
      let landedOn: string | null = null;
      function ToolProbe() {
        const location = useLocation();
        handedOff = (location.state as { handoffFile?: File } | null)
          ?.handoffFile;
        landedOn = location.pathname;
        return <p>deck tool page</p>;
      }
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const { container } = render(
        <MemoryRouter initialEntries={['/upload']}>
          <QueryClientProvider client={queryClient}>
            <Routes>
              <Route
                path="/upload"
                element={<UploadForm setErrorMessage={vi.fn()} />}
              />
              <Route path={route} element={<ToolProbe />} />
            </Routes>
          </QueryClientProvider>
        </MemoryRouter>
      );
      const deck = new File(['zip'], 'Biology.zip', {
        type: 'application/zip',
      });
      const input = container.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement;
      Object.defineProperty(input, 'files', {
        value: [deck],
        configurable: true,
      });
      input.removeAttribute('required');
      await act(async () => {
        container
          .querySelector('form')!
          .dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true })
          );
      });

      fireEvent.click(await screen.findByRole('button', { name: button }));

      expect(await screen.findByText('deck tool page')).toBeInTheDocument();
      expect(landedOn).toBe(finalPath);
      expect(handedOff).toBe(deck);
      expect(track).toHaveBeenCalledWith('apkg_upload_handoff_clicked', {
        to: tool,
      });
    }
  );

  it('converts notes handed over from a deck tool straight away', async () => {
    const fetchMock = vi.fn().mockImplementation(() => new Promise(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    const notes = new File(['# notes'], 'notes.zip', {
      type: 'application/zip',
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <MemoryRouter
        initialEntries={[
          { pathname: '/upload', state: { handoffFile: notes } },
        ]}
      >
        <QueryClientProvider client={queryClient}>
          <UploadForm setErrorMessage={vi.fn()} />
        </QueryClientProvider>
      </MemoryRouter>
    );

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/upload/file',
        expect.objectContaining({ method: 'post' })
      )
    );
    const body = fetchMock.mock.calls.find(
      ([url]) => url === '/api/upload/file'
    )?.[1].body as FormData;
    expect((body.get('pakker') as File).name).toBe('notes.zip');
    expect(track).toHaveBeenCalledWith(
      'upload_submitted',
      expect.objectContaining({
        input_format: 'zip',
        trigger: 'handoff',
        retry: false,
      })
    );
  });

  it('clicking the apkg-reject primary action resets the form and opens the file picker', async () => {
    const jsonBody = {
      code: 'unsupported_format',
      message: 'This file is already an Anki deck.',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(jsonBody) }),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      expect(container.textContent).toMatch(
        /This is already a finished Anki deck/
      );
    });

    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const clickSpy = vi.spyOn(fileInput, 'click');

    const primary = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Choose a different file'
    )!;
    let labelLeftAlone = true;
    await act(async () => {
      labelLeftAlone = fireEvent.click(primary);
    });

    expect(clickSpy).toHaveBeenCalled();
    expect(labelLeftAlone).toBe(false);
    await waitFor(() => {
      expect(
        container.textContent?.includes('This is already a finished Anki deck')
      ).toBe(false);
    });
  });

  it('renders empty-deck spec copy with docs link on the 200 + 0-cards path', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'X-Card-Count': '0',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      const body = container.querySelector('[class*="emptyBody"]');
      expect(body?.textContent).toContain('No cards were found in this file.');
      expect(body?.textContent).toContain(
        'Most files need a toggle-list (Notion) or a question/answer pair'
      );
      const link = container.querySelector(
        'a[href="/documentation/help/common-problems/"]'
      );
      expect(link?.textContent).toBe('common problems');
    });
  });

  it('shows text-file-specific empty copy when a .txt yields 0 cards', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'X-Card-Count': '0',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const file = new File(['just prose'], 'study notes.txt', {
      type: 'text/plain',
    });
    Object.defineProperty(fileInput, 'files', {
      value: [file],
      configurable: true,
    });

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      const body = container.querySelector('[class*="emptyBody"]');
      expect(body?.textContent).toContain('No cards in this file.');
      expect(body?.textContent).toContain('question - answer');
      expect(body?.textContent).toContain('separate the two with a tab');
    });
  });

  it('points a signed-out prose .txt at the paid plan without naming a missing button', async () => {
    const proseBody = {
      code: 'empty_export',
      message: 'No cards were found in this file.',
      filename: 'notes.txt',
      docsLink: '/documentation/help/common-problems',
      empty_reason: 'no_toggles',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(proseBody) }),
        text: () => Promise.resolve(JSON.stringify(proseBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(fileInput, 'files', {
      value: [new File(['just prose'], 'notes.txt', { type: 'text/plain' })],
      configurable: true,
    });
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
    });
    await waitFor(() => {
      const body = container.querySelector('[class*="emptyBody"]');
      expect(body?.textContent).not.toContain('Make cards with AI');
      expect(body?.textContent).toContain('question - answer');
    });
    expect(
      screen.getByRole('link', { name: 'Get AI cards with a paid plan' })
    ).toHaveAttribute('href', '/pricing/');
  });

  it('routes a 400 with code=empty_export into the emptyDeck info card', async () => {
    const jsonBody = {
      code: 'empty_export',
      message:
        'No cards were found in this file. Most files need a toggle-list (Notion) or a question/answer pair to become cards. See common problems for the formats that work.',
      filename: 'notes.zip',
      docsLink: '/documentation/help/common-problems',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(jsonBody) }),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      const body = container.querySelector('[class*="emptyBody"]');
      expect(body?.textContent).toContain(
        'Most files need a toggle-list (Notion) or a question/answer pair'
      );
      expect(container.querySelector('[class*="errorBody"]')).toBeNull();
      expect(
        container.querySelector('[class*="emptyDownloadButton"]')
      ).toBeNull();
    });
  });

  it('shows what was read above the empty-deck guidance', async () => {
    const jsonBody = {
      code: 'empty_export',
      message: 'No cards were found in this file.',
      filename: 'notes.html',
      docsLink: '/documentation/help/common-problems',
      empty_reason: 'no_toggles',
      reading: {
        kind: 'document',
        words: 3200,
        headings: 14,
        listItems: 0,
        tables: 0,
        toggles: 0,
        images: 0,
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(jsonBody) }),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      const reading = container.querySelector('[class*="emptyReading"]');
      expect(reading?.textContent).toBe(
        'We read 3200 words and 14 headings. Nothing in it is shaped like a card: no toggles and no question-and-answer pairs.'
      );
      expect(
        container.querySelector('[class*="emptyBody"]')?.textContent
      ).toContain(
        'Put each question in a toggle with its answer inside it, then convert again. See common problems for the formats that work.'
      );
    });
  });

  it('lets the rescue sample front and back follow their own script', async () => {
    const jsonBody = {
      code: 'empty_export',
      message: 'No cards were found in this file.',
      filename: 'notes.html',
      docsLink: '/documentation/help/common-problems',
      empty_reason: 'no_toggles',
      rescue: [
        {
          rule: 'heading',
          cards: 14,
          sample: [{ front: 'Krebs cycle', back: 'Makes ATP in the matrix.' }],
        },
      ],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(jsonBody) }),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
        headers: new Headers({
          'Content-Type': 'application/json',
          'X-Upload-Owner': 'none',
        }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const file = new File(['<p>prose</p>'], 'notes.html', {
      type: 'text/html',
    });
    Object.defineProperty(input, 'files', { value: [file] });
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    const front = await screen.findByText('Krebs cycle', { selector: 'span' });
    expect(front).toHaveAttribute('dir', 'auto');
    expect(
      screen.getByText('Makes ATP in the matrix.', { selector: 'span' })
    ).toHaveAttribute('dir', 'auto');
  });

  it('offers one-click rescue buttons and resubmits the files with the chosen rule', async () => {
    const jsonBody = {
      code: 'empty_export',
      message: 'No cards were found in this file.',
      filename: 'notes.html',
      docsLink: '/documentation/help/common-problems',
      empty_reason: 'no_toggles',
      rescue: [
        {
          rule: 'heading',
          cards: 14,
          sample: [{ front: 'Krebs cycle', back: 'Makes ATP in the matrix.' }],
        },
        { rule: 'bullets', cards: 40 },
      ],
    };
    const fetchMock = vi.fn().mockResolvedValue({
      redirected: false,
      status: 400,
      clone: () => ({ json: () => Promise.resolve(jsonBody) }),
      text: () => Promise.resolve(JSON.stringify(jsonBody)),
      headers: new Headers({
        'Content-Type': 'application/json',
        'X-Upload-Owner': 'none',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const file = new File(['<p>prose</p>'], 'notes.html', {
      type: 'text/html',
    });
    Object.defineProperty(input, 'files', { value: [file] });
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    const buttons = await waitFor(() => {
      const found = Array.from(
        container.querySelectorAll('[class*="rescueButton"]')
      );
      expect(found).toHaveLength(2);
      return found as HTMLButtonElement[];
    });
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Make 14 cards from the headings',
      'Make 40 cards from the bullet points',
    ]);
    expect(
      container.querySelector('[class*="emptyBody"]')?.textContent
    ).not.toContain('Put each question');
    const samples = container.querySelectorAll('[class*="rescueSample"] li');
    expect(samples).toHaveLength(1);
    expect(samples[0].textContent).toBe('Krebs cycleMakes ATP in the matrix.');

    await act(async () => {
      buttons[1].click();
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    const [, retry] = fetchMock.mock.calls[1] as [string, RequestInit];
    const sent = retry.body as FormData;
    expect(sent.get('rescue-rule')).toBe('bullets');
    expect((sent.get('pakker') as File).name).toBe('notes.html');
    expect(track).toHaveBeenCalledWith(
      'upload_submitted',
      expect.objectContaining({ trigger: 'resend', retry: true })
    );
  });

  it('offers no rescue buttons for a multi-file submit', async () => {
    const jsonBody = {
      code: 'empty_export',
      message: 'No cards were found in this file.',
      filename: 'a.html',
      docsLink: '/documentation/help/common-problems',
      empty_reason: 'no_toggles',
      rescue: [{ rule: 'heading', cards: 2 }],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(jsonBody) }),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [
        new File(['<p>a</p>'], 'a.html', { type: 'text/html' }),
        new File(['<p>b</p>'], 'b.html', { type: 'text/html' }),
      ],
    });
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      expect(container.querySelector('[class*="emptyTitle"]')).not.toBeNull();
    });
    expect(container.querySelector('[class*="rescueButton"]')).toBeNull();
  });

  it('tells a zip-of-photos user to unzip before Photo to Deck', async () => {
    answerSignedOut();
    const jsonBody = {
      code: 'image_only_no_text',
      message: 'These look like images with no text to read.',
      filename: 'photos.zip',
      photoToDeckUrl: '/photo-to-deck',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(jsonBody) }),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [new File(['PK'], 'photos.zip', { type: 'application/zip' })],
    });
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      expect(container.textContent).toContain(
        'Photo to Deck takes the photos themselves, not the zip.'
      );
    });
    expect(container.textContent).toContain(
      '5 photos a month are free with an account.'
    );
  });

  it('shows no unzip line for a bare image that has no text', async () => {
    answerSignedOut();
    const jsonBody = {
      code: 'image_only_no_text',
      message: 'These look like images with no text to read.',
      filename: 'photo.png',
      photoToDeckUrl: '/photo-to-deck',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(jsonBody) }),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [new File(['png'], 'photo.png', { type: 'image/png' })],
    });
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      expect(container.textContent).toContain(
        'Photo to Deck turns images into cards'
      );
    });
    expect(container.textContent).not.toContain('not the zip');
    expect(container.textContent).toContain(
      '5 photos a month are free with an account.'
    );
  });

  describe('AI offer on the empty state', () => {
    const trackMock = vi.mocked(track);
    afterEach(() => {
      globalThis.localStorage.removeItem('claude-ai-flashcards');
    });
    const emptyBody = {
      code: 'empty_export',
      message: 'No cards were found in this file.',
      filename: 'notes.html',
      docsLink: '/documentation/help/common-problems',
      empty_reason: 'no_toggles',
    };
    const emptyFetch = () =>
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(emptyBody) }),
        text: () => Promise.resolve(JSON.stringify(emptyBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      });
    const submitOneFile = async (container: HTMLElement) => {
      const input = container.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement;
      Object.defineProperty(input, 'files', {
        value: [
          new File(['<p>prose</p>'], 'notes.html', { type: 'text/html' }),
        ],
      });
      const form = container.querySelector('form')!;
      await act(async () => {
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
      });
      await waitFor(() => {
        expect(container.querySelector('[class*="emptyTitle"]')).not.toBeNull();
      });
    };

    it('points an anonymous user at the paid plan and records the offer', async () => {
      vi.stubGlobal('fetch', emptyFetch());
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      await submitOneFile(container);
      const link = container.querySelector('a[href="/pricing/"]');
      expect(link?.textContent).toBe('Get AI cards with a paid plan');
      expect(trackMock).toHaveBeenCalledWith('upload_ai_rescue_shown', {
        state: 'anon',
      });
      await act(async () => {
        (link as HTMLAnchorElement).click();
      });
      expect(trackMock).toHaveBeenCalledWith('upload_ai_rescue_clicked', {
        state: 'anon',
      });
    });

    it('points a free account at the paid plan', async () => {
      mockUseUserLocals.mockReturnValue({
        data: { user: { id: 7 }, locals: { subscriber: false } },
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useUserLocals>);
      vi.stubGlobal('fetch', emptyFetch());
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      await submitOneFile(container);
      const link = container.querySelector('a[href="/pricing/"]');
      expect(link?.textContent).toBe('Get AI cards with a paid plan');
    });

    it('resubmits the file with AI on for a paying account with AI off', async () => {
      const payingAccount = { user: { id: 7 }, locals: { subscriber: true } };
      mockUseUserLocals.mockReturnValue({
        data: payingAccount,
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn().mockResolvedValue({
          data: payingAccount,
          status: 'success',
          isError: false,
        }),
      } as unknown as ReturnType<typeof useUserLocals>);
      globalThis.localStorage.setItem('claude-ai-flashcards', 'false');
      const fetchMock = emptyFetch();
      vi.stubGlobal('fetch', fetchMock);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      await submitOneFile(container);
      const button = Array.from(container.querySelectorAll('button')).find(
        (b) => b.textContent === 'Make cards with AI'
      );
      expect(button).toBeDefined();
      expect(trackMock).toHaveBeenCalledWith('upload_ai_rescue_shown', {
        state: 'paying',
      });
      await act(async () => {
        button!.click();
      });
      expect(trackMock).toHaveBeenCalledWith('upload_ai_rescue_clicked', {
        state: 'paying',
      });
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(2);
      });
      const [, retry] = fetchMock.mock.calls[1] as [string, RequestInit];
      const sent = retry.body as FormData;
      expect(sent.getAll('claude-ai-flashcards')).toEqual(['true']);
      expect((sent.get('pakker') as File).name).toBe('notes.html');
    });

    it('shows no AI button for a paying account that submitted two files', async () => {
      mockUseUserLocals.mockReturnValue({
        data: { user: { id: 7 }, locals: { subscriber: true } },
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useUserLocals>);
      vi.stubGlobal('fetch', emptyFetch());
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      const input = container.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement;
      Object.defineProperty(input, 'files', {
        value: [
          new File(['<p>a</p>'], 'a.html', { type: 'text/html' }),
          new File(['<p>b</p>'], 'b.html', { type: 'text/html' }),
        ],
      });
      const form = container.querySelector('form')!;
      await act(async () => {
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
      });
      await waitFor(() => {
        expect(container.querySelector('[class*="emptyTitle"]')).not.toBeNull();
      });
      expect(container.textContent).not.toContain('Make cards with AI');
    });

    it('offers nothing and counts nothing on a .txt empty state that is not prose', async () => {
      const txtBody = {
        ...emptyBody,
        filename: 'notes.txt',
        empty_reason: 'other',
        rescue: [{ rule: 'heading', cards: 2 }],
      };
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          redirected: false,
          status: 400,
          clone: () => ({ json: () => Promise.resolve(txtBody) }),
          text: () => Promise.resolve(JSON.stringify(txtBody)),
          headers: new Headers({ 'Content-Type': 'application/json' }),
        })
      );
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const input = container.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement;
      Object.defineProperty(input, 'files', {
        value: [new File(['prose'], 'notes.txt', { type: 'text/plain' })],
      });
      const form = container.querySelector('form')!;
      await act(async () => {
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
      });
      await waitFor(() => {
        expect(container.querySelector('[class*="emptyTitle"]')).not.toBeNull();
      });
      expect(container.querySelector('a[href="/pricing/"]')).toBeNull();
      expect(trackMock).not.toHaveBeenCalledWith(
        'upload_ai_rescue_shown',
        expect.anything()
      );
      expect(trackMock).not.toHaveBeenCalledWith(
        'upload_rescue_offered',
        expect.anything()
      );
    });

    it('does not offer AI again after the AI resend also made no cards', async () => {
      const payingAccount = { user: { id: 7 }, locals: { subscriber: true } };
      mockUseUserLocals.mockReturnValue({
        data: payingAccount,
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn().mockResolvedValue({
          data: payingAccount,
          status: 'success',
          isError: false,
        }),
      } as unknown as ReturnType<typeof useUserLocals>);
      const fetchMock = emptyFetch();
      vi.stubGlobal('fetch', fetchMock);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      await submitOneFile(container);
      const button = Array.from(container.querySelectorAll('button')).find(
        (b) => b.textContent === 'Make cards with AI'
      );
      await act(async () => {
        button!.click();
      });
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(2);
      });
      await waitFor(() => {
        expect(container.querySelector('[class*="emptyTitle"]')).not.toBeNull();
      });
      expect(container.textContent).not.toContain('Make cards with AI');
      expect(
        trackMock.mock.calls.filter(
          ([name, props]) =>
            name === 'upload_ai_rescue_shown' &&
            (props as { state: string }).state === 'paying'
        )
      ).toHaveLength(1);
    });

    it('shows no AI offer when AI already ran', async () => {
      mockUseUserLocals.mockReturnValue({
        data: { user: { id: 7 }, locals: { subscriber: true } },
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useUserLocals>);
      vi.stubGlobal('fetch', emptyFetch());
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn />
      );
      await submitOneFile(container);
      expect(container.textContent).not.toContain('Make cards with AI');
    });
  });

  it('keeps the reading off the card-filter state, where it would contradict the body', async () => {
    const jsonBody = {
      code: 'empty_export',
      message: 'No cards were found in this file.',
      filename: 'notes.html',
      docsLink: '/documentation/help/common-problems',
      empty_reason: 'all_filtered',
      reading: {
        kind: 'document',
        words: 400,
        headings: 0,
        listItems: 0,
        tables: 0,
        toggles: 5,
        images: 0,
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(jsonBody) }),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      expect(
        container.querySelector('[class*="emptyBody"]')?.textContent
      ).toContain('A card filter removed every card.');
      expect(container.querySelector('[class*="emptyReading"]')).toBeNull();
    });
  });

  const imageOnlyJsonBody = {
    code: 'image_only_no_text',
    message:
      'These look like images — no text to read. Turn them into cards with Photo to Deck.',
    filename: 'lecture-page.png',
    photoToDeckUrl: '/photo-to-deck',
  };

  function stubImageOnlyFetch() {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(imageOnlyJsonBody) }),
        text: () => Promise.resolve(JSON.stringify(imageOnlyJsonBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );
  }

  async function submitImageOnly() {
    const result = renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    const form = result.container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    return result;
  }

  it('opens Photo to Deck for an image-only upload while the session is unknown', async () => {
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    mockUseUserLocals.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error('offline'),
      isError: true,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    stubImageOnlyFetch();

    await submitImageOnly();

    const cta = await screen.findByRole('link', {
      name: 'Open Photo to Deck',
    });
    expect(cta).toHaveAttribute('href', '/photo-to-deck');
    expect(screen.queryByText('Create a free account')).toBeNull();
    expect(
      screen.queryByText('5 photos a month are free with an account.')
    ).toBeNull();
    const stateParagraphs = Array.from(
      cta.closest('[class*="stateContent"]')?.querySelectorAll('p') ?? [],
      (paragraph) => paragraph.textContent
    );
    expect(stateParagraphs).toEqual([
      'Photo to Deck turns images into cards',
      "There's no text to read here, so there's nothing to convert. Photo to Deck reads your image with AI and drafts cards you check before you download.",
    ]);
    expect(
      cta.closest('[class*="stateContent"]')?.querySelector('div[aria-hidden]')
    ).toBeNull();
    fireEvent.click(cta);
    expect(trackMock).toHaveBeenCalledWith('image_only_photo_deck_clicked', {
      context: 'unknown',
    });
  });

  it('sends an anonymous image-only upload to a free account, not the sign-in wall', async () => {
    answerSignedOut();
    stubImageOnlyFetch();

    const { container } = await submitImageOnly();

    const cta = await screen.findByRole('link', {
      name: 'Create a free account',
    });
    expect(cta).toHaveAttribute('href', '/register?redirect=/photo-to-deck');
    expect(cta.className).toContain('actionButton');
    expect(fireEvent.click(cta)).toBe(false);
    expect(
      screen.getByText('5 photos a month are free with an account.')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Photo to Deck turns images into cards')
    ).toBeInTheDocument();
    expect(container.querySelector('[class*="errorBody"]')).toBeNull();
  });

  it('sends a signed-in image-only upload straight to Photo to Deck', async () => {
    mockUseUserLocals.mockReturnValue({
      data: {
        user: { id: 42 },
        locals: { owner: 42 },
      },
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    stubImageOnlyFetch();

    await submitImageOnly();

    expect(
      await screen.findByRole('button', { name: 'Open Photo to Deck' })
    ).toBeInTheDocument();
    expect(screen.queryByText('Create a free account')).toBeNull();
    expect(
      screen.queryByText('5 photos a month are free with an account.')
    ).toBeNull();
  });

  it.each([
    [
      'signed-out',
      {
        user: { email_verified: false },
        locals: {},
        features: { thinDeckAiOffer: true },
      },
      'link',
      'Create a free account',
    ],
    [
      'signed-in',
      {
        user: { id: 42 },
        locals: { owner: 42 },
        features: { thinDeckAiOffer: true },
      },
      'button',
      'Open Photo to Deck',
    ],
  ] as const)(
    'keeps the %s image-only state the same with the thin-deck AI offer on',
    async (_, data, role, name) => {
      mockUseUserLocals.mockReturnValue({
        data,
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useUserLocals>);
      onTestFinished(() => {
        mockUseUserLocals.mockReturnValue({
          data: undefined,
          isLoading: false,
          error: null,
          isError: false,
          refetch: vi.fn(),
        } as unknown as ReturnType<typeof useUserLocals>);
      });
      stubImageOnlyFetch();

      await submitImageOnly();

      expect(await screen.findByRole(role, { name })).toBeInTheDocument();
      expect(
        screen.queryByRole('link', { name: 'Open Photo to Deck' })
      ).toBeNull();
    }
  );

  it('tags image_only_photo_deck_clicked with the anonymous context', async () => {
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    answerSignedOut();
    stubImageOnlyFetch();

    await submitImageOnly();

    const cta = await screen.findByRole('link', {
      name: 'Create a free account',
    });
    fireEvent.click(cta);

    expect(trackMock).toHaveBeenCalledWith('image_only_photo_deck_shown');
    expect(trackMock).toHaveBeenCalledWith('image_only_photo_deck_clicked', {
      context: 'anonymous',
    });
  });

  it('tags image_only_photo_deck_clicked with the signed-in context', async () => {
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    mockUseUserLocals.mockReturnValue({
      data: {
        user: { id: 42 },
        locals: { owner: 42 },
      },
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    stubImageOnlyFetch();

    await submitImageOnly();

    const cta = await screen.findByRole('button', {
      name: 'Open Photo to Deck',
    });
    fireEvent.click(cta);

    await waitFor(() =>
      expect(trackMock).toHaveBeenCalledWith('image_only_photo_deck_clicked', {
        context: 'signed_in',
        photos: 0,
      })
    );
  });

  it('hands the photos inside an uploaded zip to Photo to Deck', async () => {
    mockUseUserLocals.mockReturnValue({
      data: { user: { id: 42 }, locals: { owner: 42 } },
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    stubImageOnlyFetch();
    const { zipSync } = await import('fflate');
    const zip = new File(
      [
        zipSync({
          'slides/02.png': new TextEncoder().encode('two'),
          'slides/01.png': new TextEncoder().encode('one'),
        }),
      ],
      'slides.zip',
      { type: 'application/zip' }
    );
    function PhotoProbe() {
      const location = useLocation();
      const photos = (location.state as { handoffPhotos?: File[] } | null)
        ?.handoffPhotos;
      return <p>handed: {(photos ?? []).map((p) => p.name).join(',')}</p>;
    }
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { container } = render(
      <MemoryRouter initialEntries={['/upload']}>
        <QueryClientProvider client={queryClient}>
          <Routes>
            <Route
              path="/upload"
              element={<UploadForm setErrorMessage={vi.fn()} />}
            />
            <Route path="/photo-to-deck" element={<PhotoProbe />} />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    );
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [zip], configurable: true });
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
    });

    fireEvent.click(
      await screen.findByRole('button', { name: 'Open Photo to Deck' })
    );

    expect(
      await screen.findByText('handed: 01.png,02.png')
    ).toBeInTheDocument();
  });

  it('shows the Photo to Deck state for an iPhone HEIC photo without uploading it', async () => {
    const requests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        requests.push(url);
        return Promise.resolve(new Response('{}'));
      })
    );
    sessionStorage.setItem('upload_pending_filename', 'older.pdf');
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [new File(['h'], 'IMG_0001.HEIC', { type: 'image/heic' })],
      configurable: true,
    });
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
    });

    expect(
      await screen.findByText('Photo to Deck turns images into cards')
    ).toBeInTheDocument();
    expect(requests).not.toContain('/api/upload/file');
    expect(sessionStorage.getItem('upload_pending_filename')).toBeNull();
  });

  it('tracks upload_failed with reason=network when fetch throws a TypeError', async () => {
    const { track } = await import('../../../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      const calls = trackMock.mock.calls.filter(
        ([name]) => name === 'upload_failed'
      );
      expect(calls).toHaveLength(1);
      expect(calls[0][1]).toMatchObject({ reason: 'network' });
    });
  });

  describe('upload failure reporting', () => {
    function stubFetch(uploadError: Error) {
      const reports: Array<Record<string, unknown>> = [];
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string, init?: RequestInit) => {
          if (url === '/api/events/errors') {
            reports.push(JSON.parse(init?.body as string));
            return Promise.resolve(new Response(null));
          }
          return Promise.reject(uploadError);
        })
      );
      return reports;
    }

    async function submitUpload(file?: File) {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      if (file != null) {
        const fileInput = container.querySelector(
          'input[type="file"]'
        ) as HTMLInputElement;
        Object.defineProperty(fileInput, 'files', {
          value: [file],
          configurable: true,
        });
      }
      const form = container.querySelector('form')!;
      await act(async () => {
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
      });
    }

    it('keeps a network failure out of the ops error log and records its elapsed seconds', async () => {
      const { track } = await import('../../../../lib/analytics/track');
      const trackMock = vi.mocked(track);
      trackMock.mockClear();
      const reports = stubFetch(new TypeError('Failed to fetch'));
      const file = new File(['x'], 'Study Notes.PDF');

      await submitUpload(file);

      await waitFor(() =>
        expect(trackMock).toHaveBeenCalledWith(
          'upload_failed',
          expect.objectContaining({
            reason: 'network',
            fileExt: '.pdf',
            elapsedSeconds: expect.any(Number),
          })
        )
      );
      expect(reports).toEqual([]);
    });

    it('asks for a fresh pick when the first byte reads but the rest of the file does not, without uploading', async () => {
      const { track } = await import('../../../../lib/analytics/track');
      const trackMock = vi.mocked(track);
      trackMock.mockClear();
      const requests: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) => {
          requests.push(url);
          return Promise.resolve(new Response(null));
        })
      );
      const file = new File(['xyz'], 'cloud.pdf');
      Object.defineProperty(file, 'arrayBuffer', {
        value: () =>
          Promise.reject(new DOMException('partial', 'NotReadableError')),
      });

      await submitUpload(file);

      await waitFor(() =>
        expect(
          screen.getByText("We couldn't read this file")
        ).toBeInTheDocument()
      );
      expect(requests).not.toContain('/api/upload/file');
      expect(trackMock).toHaveBeenCalledWith(
        'upload_file_unreadable',
        expect.objectContaining({ reason: 'partial', fileExt: '.pdf' })
      );
    });

    it('asks for a fresh pick when the browser can no longer read the file, without uploading', async () => {
      const { track } = await import('../../../../lib/analytics/track');
      const trackMock = vi.mocked(track);
      trackMock.mockClear();
      const requests: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) => {
          requests.push(url);
          return Promise.resolve(new Response(null));
        })
      );
      const file = new File(['x'], 'notes.zip');
      Object.defineProperty(file, 'slice', {
        value: () => ({
          arrayBuffer: () =>
            Promise.reject(new DOMException('changed', 'NotReadableError')),
        }),
      });

      await submitUpload(file);

      await waitFor(() =>
        expect(
          screen.getByText("We couldn't read this file")
        ).toBeInTheDocument()
      );
      expect(
        screen.getByRole('button', { name: 'Choose the file again' })
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      expect(requests).not.toContain('/api/upload/file');
      expect(requests).not.toContain('/api/events/errors');
      expect(trackMock).toHaveBeenCalledWith(
        'upload_file_unreadable',
        expect.objectContaining({ reason: 'changed', fileExt: '.zip' })
      );
      expect(trackMock).not.toHaveBeenCalledWith(
        'upload_failed',
        expect.anything()
      );
    });

    it('names a 0-byte pick as empty and asks for the downloaded copy, without uploading', async () => {
      const { track } = await import('../../../../lib/analytics/track');
      const trackMock = vi.mocked(track);
      trackMock.mockClear();
      const requests: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) => {
          requests.push(url);
          return Promise.resolve(new Response(null));
        })
      );

      await submitUpload(new File([], 'placeholder.pdf'));

      await waitFor(() =>
        expect(screen.getByText('This file is empty')).toBeInTheDocument()
      );
      expect(
        screen.getByText(/open it once so it downloads to your computer/)
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Choose the file again' })
      ).toBeInTheDocument();
      expect(requests).not.toContain('/api/upload/file');
      expect(trackMock).toHaveBeenCalledWith(
        'upload_file_unreadable',
        expect.objectContaining({
          reason: 'empty',
          fileExt: '.pdf',
          fileSizeBytes: 0,
        })
      );
      expect(trackMock).not.toHaveBeenCalledWith(
        'upload_failed',
        expect.anything()
      );
    });

    it('does not report a non-network upload error', async () => {
      const { track } = await import('../../../../lib/analytics/track');
      const trackMock = vi.mocked(track);
      trackMock.mockClear();
      const reports = stubFetch(new Error('Unexpected server error'));

      await submitUpload();

      await waitFor(() =>
        expect(trackMock).toHaveBeenCalledWith(
          'upload_failed',
          expect.objectContaining({ reason: 'other' })
        )
      );
      expect(reports).toEqual([]);
    });
  });

  it('tracks upload_failed with reason=other when fetch throws a non-network Error', async () => {
    const { track } = await import('../../../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('Unexpected server error'))
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      const calls = trackMock.mock.calls.filter(
        ([name]) => name === 'upload_failed'
      );
      expect(calls).toHaveLength(1);
      expect(calls[0][1]).toMatchObject({ reason: 'other' });
    });
  });

  it('fires upload_error_chat_resolved_retry when chat was engaged and a subsequent conversion succeeds', async () => {
    const { track } = await import('../../../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    const failResponse = {
      redirected: false,
      status: 400,
      clone: () => ({ json: () => Promise.reject(new Error('not json')) }),
      text: () => Promise.resolve('Bad request'),
      headers: new Headers({ 'Content-Type': 'text/plain' }),
    };
    const successResponse = {
      redirected: false,
      status: 200,
      headers: new Headers({
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="deck.apkg"',
        'X-Card-Count': '5',
      }),
      blob: () => Promise.resolve(new Blob(['fake'])),
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(failResponse)
      .mockResolvedValue(successResponse);
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;

    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      expect(
        container.querySelector(
          'button[aria-controls="error-state-chat-panel"]'
        )
      ).not.toBeNull();
    });

    const toggle = container.querySelector(
      'button[aria-controls="error-state-chat-panel"]'
    ) as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(toggle);
    });

    trackMock.mockClear();

    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      const calls = trackMock.mock.calls.filter(
        ([name]) => name === 'upload_error_chat_resolved_retry'
      );
      expect(calls).toHaveLength(1);
    });
  });

  it('does not fire upload_error_chat_resolved_retry when error chat was never engaged', async () => {
    const { track } = await import('../../../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '5',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      expect(
        screen.getByText('No empty backs, no stray characters. Ready for Anki.')
      ).toBeInTheDocument();
    });

    const calls = trackMock.mock.calls.filter(
      ([name]) => name === 'upload_error_chat_resolved_retry'
    );
    expect(calls).toHaveLength(0);
  });

  it('fires make_another_deck_clicked when the success-state button is clicked', async () => {
    const { track } = await import('../../../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    const gtag = (globalThis as AnalyticsGlobals).gtag!;

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '5',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    const button = await screen.findByRole('button', {
      name: 'Make another deck',
    });
    expect(button.className).toMatch(/secondaryButton/);

    trackMock.mockClear();
    await act(async () => {
      fireEvent.click(button);
    });

    expect(gtag).toHaveBeenCalledWith('event', 'make_another_deck_clicked');
    const clickedCalls = trackMock.mock.calls.filter(
      ([name]) => name === 'make_another_deck_clicked'
    );
    expect(clickedCalls).toHaveLength(1);
  });

  it('suppresses the uploaded filename in success copy from Hotjar recordings', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'File-Name': encodeURIComponent('private-notes.apkg'),
          'X-Card-Count': '5',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    const form = document.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    const successCopy = await screen.findByText(
      'private-notes.apkg was saved to your downloads'
    );
    expect(successCopy).toHaveAttribute('data-hj-suppress');
  });

  it('recovers a dropped download from the server copy when the response carries a key', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'File-Name': encodeURIComponent('private-notes.apkg'),
          'X-Card-Count': '5',
          'X-Download-Key': 'owner-1-123-req.apkg',
        }),
        blob: () => Promise.reject(new TypeError('Load failed')),
      })
    );
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    const form = document.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(
      await screen.findByText(
        "Your download didn't finish. The deck is saved to My decks."
      )
    ).toBeInTheDocument();
    const download = screen.getByRole('link', { name: 'Download deck' });
    expect(download).toHaveAttribute(
      'href',
      '/api/download/u/owner-1-123-req.apkg'
    );
    expect(screen.queryByText(/was saved to your downloads/)).toBeNull();
    expect(trackMock).toHaveBeenCalledWith(
      'upload_failed',
      expect.objectContaining({ reason: 'network', recovered: true })
    );
  });

  it('still fails the upload when the body read fails without a download key', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'File-Name': encodeURIComponent('private-notes.apkg'),
          'X-Card-Count': '5',
        }),
        blob: () => Promise.reject(new TypeError('Load failed')),
      })
    );
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    const form = document.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(screen.queryByRole('link', { name: 'Download deck' })).toBeNull();
    expect(trackMock).toHaveBeenCalledWith(
      'upload_failed',
      expect.objectContaining({ reason: 'network' })
    );
    expect(trackMock).not.toHaveBeenCalledWith(
      'upload_failed',
      expect.objectContaining({ recovered: true })
    );
  });
});

describe('UploadForm multi-deck batch', () => {
  beforeEach(() => {
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    (globalThis as AnalyticsGlobals).hj = vi.fn();
  });

  afterEach(() => {
    delete (globalThis as AnalyticsGlobals).gtag;
    delete (globalThis as AnalyticsGlobals).hj;
    vi.restoreAllMocks();
  });

  const batchBody = {
    kind: 'batch',
    workspaceId: 'ws-1',
    deckCount: 2,
    decks: [
      {
        name: 'Biology 101',
        filename: 'Biology 101.apkg',
        downloadUrl: '/download/ws-1/Biology%20101.apkg',
      },
      {
        name: 'Chemistry',
        filename: 'Chemistry.apkg',
        downloadUrl: '/download/ws-1/Chemistry.apkg',
      },
    ],
    bulkUrl: '/download/ws-1/bulk',
  };

  function stubBatchFetch() {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: () => Promise.resolve(batchBody),
      })
    );
  }

  it('shows the blank-back notice under a multi-deck batch', async () => {
    vi.stubGlobal('location', {
      href: '',
      origin: 'http://localhost',
    } as Location);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: () => Promise.resolve({ ...batchBody, blankBackCount: 4 }),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(
      await screen.findByText(
        /4 cards have no answer, so their backs are blank\./
      )
    ).toBeInTheDocument();
  });

  it('keeps deck names out of the batch download labels and tooltips', async () => {
    vi.stubGlobal('location', {
      href: '',
      origin: 'http://localhost',
    } as Location);
    stubBatchFetch();

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
    });

    await screen.findAllByText('2 decks ready');
    expect(
      container.querySelector('[title*="Biology"], [aria-label*="Biology"]')
    ).toBeNull();
  });

  it('renders an in-page deck list instead of navigating away on a multi-deck batch', async () => {
    const locationStub = { href: '', origin: 'http://localhost' } as Location;
    vi.stubGlobal('location', locationStub);
    stubBatchFetch();

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await screen.findAllByText('2 decks ready');
    expect(locationStub.href).toBe('');

    const rowLink = (deckName: string) =>
      within(screen.getByText(deckName).closest('li')!).getByRole('link', {
        name: 'Download',
      }) as HTMLAnchorElement;
    const biology = rowLink('Biology 101');
    const chemistry = rowLink('Chemistry');
    expect(biology.getAttribute('href')).toBe(
      '/download/ws-1/Biology%20101.apkg'
    );
    expect(chemistry.getAttribute('href')).toBe(
      '/download/ws-1/Chemistry.apkg'
    );

    const downloadAll = screen.getByText(
      'Download all (zip)'
    ) as HTMLAnchorElement;
    expect(downloadAll.getAttribute('href')).toBe('/download/ws-1/bulk');
    expect(downloadAll.className).toContain('actionButton');
  });

  it('suppresses deck names in the batch list from Hotjar recordings', async () => {
    stubBatchFetch();
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    const deckName = await screen.findByText('Biology 101');
    expect(deckName).toHaveAttribute('data-hj-suppress');
  });

  it('tells the batch Download links apart by their deck name, with ids free of names', async () => {
    stubBatchFetch();
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await screen.findByText('Biology 101');
    expect(
      screen
        .getByRole('link', { name: 'Download', description: 'Biology 101' })
        .getAttribute('aria-describedby')
    ).toBe('upload-batch-deck-name-0');
    expect(
      screen.getByRole('link', { name: 'Download', description: 'Chemistry' })
    ).toHaveAttribute('aria-describedby', 'upload-batch-deck-name-1');
  });
});

describe('signed-out card-cap hint on the idle drop zone', () => {
  beforeEach(() => {
    mockUseCardUsage.mockReturnValue(null);
    mockGet2ankiApi.mockReturnValue({
      getHeldDeck: vi.fn().mockResolvedValue(null),
      getUploads: vi.fn().mockResolvedValue([]),
    } as unknown as ReturnType<typeof get2ankiApi>);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setLocals(data: ReturnType<typeof useUserLocals>['data']) {
    mockUseUserLocals.mockReturnValue({
      data,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    });
  }

  const capHint =
    'Without an account, you get up to 21 cards per conversion. A free account unlocks 100 cards a month.';

  it('tells a signed-out visitor the per-conversion cap and the free monthly allowance', () => {
    setLocals({
      user: null,
      locals: {},
    } as unknown as ReturnType<typeof useUserLocals>['data']);
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    expect(screen.getByText(capHint)).toBeInTheDocument();
  });

  it('hides the cap hint once the visitor is signed in', () => {
    setLocals({
      user: { id: 7 },
      locals: {},
    } as unknown as ReturnType<typeof useUserLocals>['data']);
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    expect(
      screen.queryByText(/you get up to 21 cards per conversion/)
    ).not.toBeInTheDocument();
  });

  function setLocalsLoading() {
    mockUseUserLocals.mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
      isError: false,
      refetch: vi.fn(),
    });
  }

  it('shows the cap hint while the session loads for a visitor with no session', () => {
    setLocalsLoading();
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    expect(screen.getByText(capHint)).toBeInTheDocument();
  });

  it('keeps the cap hint out while the session loads on a page marked signed in', () => {
    setLocalsLoading();
    document.documentElement.dataset.auth = '1';
    try {
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      expect(
        screen.queryByText(/you get up to 21 cards per conversion/)
      ).not.toBeInTheDocument();
    } finally {
      delete document.documentElement.dataset.auth;
    }
  });
});

describe('held-deck gate screen-reader announcement', () => {
  const anonymousLocals = {
    user: null,
    locals: {},
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  beforeEach(() => {
    vi.unstubAllGlobals();
    mockUseCardUsage.mockReturnValue(null);
    mockUseUserLocals.mockReturnValue({
      data: anonymousLocals,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function stubHeldFetch(held: {
    cardCount: number;
    cardsHeldBack: number;
    totalCards: number;
    cookieMinted?: boolean;
    passFirstArm?: 'control' | 'pass_first';
  }) {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: () => Promise.resolve({ kind: 'held', ...held }),
      })
    );
  }

  async function submitHeld(held: {
    cardCount: number;
    cardsHeldBack: number;
    totalCards: number;
    cookieMinted?: boolean;
    passFirstArm?: 'control' | 'pass_first';
  }) {
    stubHeldFetch(held);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    return container;
  }

  it('announces the whole file when it fits a free month', async () => {
    const container = await submitHeld({
      cardCount: 21,
      cardsHeldBack: 13,
      totalCards: 34,
    });
    await waitFor(() => {
      const live = container.querySelector('output[aria-live="polite"]');
      expect(live?.textContent).toBe(
        'All 34 cards are ready. Create a free account to download them.'
      );
    });
  });

  describe('when the anon id cookie was minted on the upload', () => {
    const COOKIE_LOST_LIVE =
      "All 34 cards are ready. This browser can't keep your deck. Sign up first, then upload again. After paying, drop the file again to get all 34 cards.";

    function clearAnonIdCookie() {
      document.cookie =
        'anon_id=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
    }

    afterEach(clearAnonIdCookie);

    it('announces that the browser cannot keep the deck when the cookie did not stick', async () => {
      clearAnonIdCookie();
      const container = await submitHeld({
        cardCount: 21,
        cardsHeldBack: 13,
        totalCards: 34,
        cookieMinted: true,
      });
      await waitFor(() => {
        const live = container.querySelector('output[aria-live="polite"]');
        expect(live?.textContent).toBe(COOKIE_LOST_LIVE);
      });
    });

    it('announces the cookie loss on the pass-first gate too', async () => {
      clearAnonIdCookie();
      const container = await submitHeld({
        cardCount: 21,
        cardsHeldBack: 13,
        totalCards: 34,
        cookieMinted: true,
        passFirstArm: 'pass_first',
      });
      await waitFor(() => {
        const live = container.querySelector('output[aria-live="polite"]');
        expect(live?.textContent).toBe(COOKIE_LOST_LIVE);
      });
    });

    it('announces the saved deck as usual when the minted cookie stuck', async () => {
      document.cookie = 'anon_id=fresh-anon; path=/';
      const container = await submitHeld({
        cardCount: 21,
        cardsHeldBack: 13,
        totalCards: 34,
        cookieMinted: true,
      });
      await waitFor(() => {
        const live = container.querySelector('output[aria-live="polite"]');
        expect(live?.textContent).toBe(
          'All 34 cards are ready. Create a free account to download them.'
        );
      });
    });
  });

  it('announces every card and both routes when the file is over a free month', async () => {
    const container = await submitHeld({
      cardCount: 21,
      cardsHeldBack: 100,
      totalCards: 121,
    });
    await waitFor(() => {
      const live = container.querySelector('output[aria-live="polite"]');
      expect(live?.textContent).toBe(
        'All 121 cards are ready. A Day Pass gets all of them now, or a free account gets the first 100.'
      );
    });
  });

  it('keeps the sign-up-first gate for a hold the server put in the control arm', async () => {
    const container = await submitHeld({
      cardCount: 21,
      cardsHeldBack: 100,
      totalCards: 121,
      passFirstArm: 'control',
    });
    await waitFor(() => {
      const live = container.querySelector('output[aria-live="polite"]');
      expect(live?.textContent).toBe(
        'All 121 cards are ready. A Day Pass gets all of them now, or a free account gets the first 100.'
      );
    });
    expect(
      screen.queryByRole('button', { name: /Semester Pass/ })
    ).not.toBeInTheDocument();
  });

  it('shows the pass-first gate and announces the preview, not the free month, for a hold in the pass-first arm', async () => {
    const container = await submitHeld({
      cardCount: 21,
      cardsHeldBack: 163,
      totalCards: 184,
      passFirstArm: 'pass_first',
    });
    await waitFor(() => {
      const live = container.querySelector('output[aria-live="polite"]');
      expect(live?.textContent).toBe(
        '184 cards ready. Get a pass and all of them are ready to download, no re-upload. A free account gets the first 21.'
      );
    });
    expect(
      screen.getByRole('button', { name: /Semester Pass/ })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'Create a free account for the first 21 cards',
      })
    ).toBeInTheDocument();
    expect(screen.queryByText(/first 100 cards/)).not.toBeInTheDocument();
  });
});

describe('limit state', () => {
  beforeEach(() => {
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
    } as unknown as ReturnType<typeof get2ankiApi>);
    mockUseCardUsage.mockReturnValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const loggedInData = {
    user: { id: 1 },
    locals: {
      owner: 1,
      patreon: false,
      subscriber: false,
      subscriptionInfo: { active: false, email: '', linked_email: '' },
    },
    linked_email: '',
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  const anonymousData = {
    user: null,
    locals: {
      owner: 0,
      patreon: false,
      subscriber: false,
      subscriptionInfo: { active: false, email: '', linked_email: '' },
    },
    linked_email: '',
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  // The kind is the redirect's query after `kind=`, so a test can append
  // `&cards=N` the way the server does.
  function stubLimitFetch(kind: string = 'file_size') {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: true,
        url: `http://localhost/limit?kind=${kind}`,
        status: 200,
        headers: new Headers({}),
        blob: () => Promise.resolve(new Blob([])),
      })
    );
  }

  function setUserLocals(data: ReturnType<typeof useUserLocals>['data']) {
    mockUseUserLocals.mockReturnValue({
      data,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    });
  }

  async function submitAndReachLimit() {
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    await waitFor(() => {
      expect(container.querySelector('[class*="limitContent"]')).not.toBeNull();
    });
    return container;
  }

  it('pre-emptively locks the upload form when a free user is over the monthly limit', () => {
    setUserLocals(loggedInData);
    mockUseCardUsage.mockReturnValue({
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    expect(
      screen.getByText("You've used all 100 cards this month")
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Get Day Pass/ })
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See plans' })).toBeInTheDocument();
    const fileInput = container.querySelector(
      '#pakker'
    ) as HTMLInputElement | null;
    expect(fileInput?.disabled).toBe(true);
    expect(screen.queryByText('Choose files')).not.toBeInTheDocument();
  });

  it('tells the page the zone is locked while the monthly limit wall is up', () => {
    setUserLocals(loggedInData);
    mockUseCardUsage.mockReturnValue({
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      screen.getByText("You've used all 100 cards this month")
    ).toBeInTheDocument();
    expect(readUploadZoneActivity()).toBe('locked');
  });

  describe('zone activity while the session and counts load', () => {
    const loadingCounts = {
      cards_used: 0,
      cards_limit: 100,
      unlimited: false,
      loading: true,
    };
    const sessionLoading = {
      data: undefined,
      isLoading: true,
      error: null,
      isError: false,
      refetch: vi.fn(),
    };
    let reported: UploadZoneActivity[] = [];
    let stopListening: () => void = () => {};

    beforeEach(() => {
      reported = [];
      stopListening = subscribeUploadZoneActivity(() => {
        reported.push(readUploadZoneActivity());
      });
    });

    afterEach(() => {
      stopListening();
    });

    function renderStable() {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const tree = () => (
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <UploadForm setErrorMessage={vi.fn()} />
          </QueryClientProvider>
        </MemoryRouter>
      );
      const result = render(tree());
      return { rerender: () => result.rerender(tree()) };
    }

    it('never reports idle before the wall for an account at its limit with slow counts', () => {
      mockUseUserLocals.mockReturnValue(sessionLoading);
      const { rerender } = renderStable();
      expect(readUploadZoneActivity()).toBe('busy');

      setUserLocals(loggedInData);
      mockUseCardUsage.mockReturnValue(loadingCounts);
      rerender();
      expect(readUploadZoneActivity()).toBe('busy');

      mockUseCardUsage.mockReturnValue({
        cards_used: 100,
        cards_limit: 100,
        unlimited: false,
        loading: false,
      });
      rerender();

      expect(
        screen.getByText("You've used all 100 cards this month")
      ).toBeInTheDocument();
      expect(reported).not.toContain('idle');
      expect(readUploadZoneActivity()).toBe('locked');
    });

    it('reports idle once the counts arrive for a signed-in account under its limit', () => {
      setUserLocals(loggedInData);
      mockUseCardUsage.mockReturnValue(loadingCounts);
      const { rerender } = renderStable();
      expect(readUploadZoneActivity()).toBe('busy');

      mockUseCardUsage.mockReturnValue({
        cards_used: 10,
        cards_limit: 100,
        unlimited: false,
        loading: false,
      });
      rerender();

      expect(readUploadZoneActivity()).toBe('idle');
    });

    it('reports idle once the counts arrive for a paying account with no limit', () => {
      setUserLocals(loggedInData);
      mockUseCardUsage.mockReturnValue(loadingCounts);
      const { rerender } = renderStable();
      expect(readUploadZoneActivity()).toBe('busy');

      mockUseCardUsage.mockReturnValue({
        cards_used: 900,
        cards_limit: 100,
        unlimited: true,
        loading: false,
      });
      rerender();

      expect(readUploadZoneActivity()).toBe('idle');
    });

    it('reports idle once the counts arrive for a lifetime account past the free count', () => {
      setUserLocals({
        ...loggedInData,
        user: { id: 1, patreon: true },
      } as unknown as ReturnType<typeof useUserLocals>['data']);
      mockUseCardUsage.mockReturnValue(loadingCounts);
      const { rerender } = renderStable();
      expect(readUploadZoneActivity()).toBe('busy');

      mockUseCardUsage.mockReturnValue({
        cards_used: 300,
        cards_limit: 100,
        unlimited: false,
        loading: false,
      });
      rerender();

      expect(readUploadZoneActivity()).toBe('idle');
    });

    it('reports idle for a signed-out pass holder once the session check ends', () => {
      storePassToken('cs_zone_pass');
      try {
        mockUseUserLocals.mockReturnValue(sessionLoading);
        const { rerender } = renderStable();
        expect(readUploadZoneActivity()).toBe('busy');

        setUserLocals({
          ...anonymousData,
          locals: {
            ...anonymousData?.locals,
            passKind: '24h',
            passExpiresAt: '2099-01-01T00:00:00.000Z',
          },
        } as unknown as ReturnType<typeof useUserLocals>['data']);
        rerender();

        expect(readUploadZoneActivity()).toBe('idle');
      } finally {
        clearPassToken();
      }
    });

    it('reports idle once the counts arrive for a signed-in pass holder', () => {
      setUserLocals({
        ...loggedInData,
        locals: {
          ...loggedInData?.locals,
          passKind: '7d',
          passExpiresAt: '2099-01-01T00:00:00.000Z',
        },
      } as unknown as ReturnType<typeof useUserLocals>['data']);
      mockUseCardUsage.mockReturnValue(loadingCounts);
      const { rerender } = renderStable();
      expect(readUploadZoneActivity()).toBe('busy');

      mockUseCardUsage.mockReturnValue({
        cards_used: 250,
        cards_limit: 100,
        unlimited: true,
        loading: false,
      });
      rerender();

      expect(readUploadZoneActivity()).toBe('idle');
    });

    it('reports idle for a signed-out visitor once the session settles', () => {
      mockUseUserLocals.mockReturnValue(sessionLoading);
      const { rerender } = renderStable();
      expect(readUploadZoneActivity()).toBe('busy');

      setUserLocals(anonymousData);
      rerender();

      expect(readUploadZoneActivity()).toBe('idle');
    });

    it('reports idle when the counts fetch failed and settled without data', () => {
      setUserLocals(loggedInData);
      mockUseCardUsage.mockReturnValue(loadingCounts);
      const { rerender } = renderStable();

      mockUseCardUsage.mockReturnValue({ ...loadingCounts, loading: false });
      rerender();

      expect(readUploadZoneActivity()).toBe('idle');
    });

    it('stays idle when the counts refetch in the background after settling', () => {
      setUserLocals(loggedInData);
      mockUseCardUsage.mockReturnValue({ ...loadingCounts, loading: false });
      const { rerender } = renderStable();
      expect(readUploadZoneActivity()).toBe('idle');

      mockUseCardUsage.mockReturnValue(loadingCounts);
      rerender();

      expect(reported).not.toContain('busy');
      expect(readUploadZoneActivity()).toBe('idle');
    });

    it('stays idle when a failed session call retries after settling', () => {
      mockUseUserLocals.mockReturnValue({
        ...sessionLoading,
        isLoading: false,
        isError: true,
      });
      const { rerender } = renderStable();
      expect(readUploadZoneActivity()).toBe('idle');

      mockUseUserLocals.mockReturnValue(sessionLoading);
      rerender();

      expect(reported).not.toContain('busy');
      expect(readUploadZoneActivity()).toBe('idle');
    });
  });

  it('explains the paused plan on the locked wall after a failed renewal', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        redirected: false,
        json: async () => ({
          subscriptions: [
            {
              id: 'sub_test',
              status: 'past_due',
              created: null,
              cancel_at_period_end: false,
              cancel_at: null,
              canceled_at: null,
              current_period_end: null,
              paused_until: null,
              cancellation_reason: null,
              plan: null,
            },
          ],
        }),
      })
    );
    setUserLocals(loggedInData);
    mockUseCardUsage.mockReturnValue({
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      await screen.findByText(/^Your subscription is paused until/)
    ).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('offers the Semester Pass beside the leading Day Pass on the locked wall', () => {
    setUserLocals(loggedInData);
    mockUseCardUsage.mockReturnValue({
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    const day = screen.getByRole('button', { name: /Get Day Pass/ });
    const semester = screen.getByRole('button', { name: /Get Semester Pass/ });
    const plans = screen.getByRole('link', { name: 'See plans' });
    expect(
      day.compareDocumentPosition(semester) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      semester.compareDocumentPosition(plans) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(day.className).toContain('primary');
    expect(screen.getAllByRole('button', { name: /Day Pass/ })).toHaveLength(1);
    expect(screen.getByText('Pay once — no subscription')).toBeInTheDocument();
  });

  it('starts a Semester Pass checkout from the locked wall tagged to the upload wall', async () => {
    setUserLocals(loggedInData);
    mockUseCardUsage.mockReturnValue({
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    const startPassCheckout = vi.fn().mockResolvedValue({ status: 'error' });
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout,
    } as unknown as ReturnType<typeof get2ankiApi>);
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: /Get Semester Pass/ })
      );
    });

    expect(startPassCheckout).toHaveBeenCalledWith(
      '120d',
      undefined,
      'upload-limit-wall'
    );
    expect(track).toHaveBeenCalledWith('paywall_upgrade_clicked', {
      surface: 'upload-limit-wall',
      plan: 'semester_pass',
    });
    expect(track).toHaveBeenCalledWith('paywall_pass_clicked', {
      surface: 'upload-limit-wall',
      plan: 'semester',
    });
  });

  it('reports a Day Pass click from the locked wall under the upload wall surface', async () => {
    setUserLocals(loggedInData);
    mockUseCardUsage.mockReturnValue({
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    const startPassCheckout = vi.fn().mockResolvedValue({ status: 'error' });
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout,
    } as unknown as ReturnType<typeof get2ankiApi>);
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Get Day Pass/ }));
    });

    expect(startPassCheckout).toHaveBeenCalledWith(
      '24h',
      undefined,
      'upload-limit-wall'
    );
    expect(track).toHaveBeenCalledWith('paywall_upgrade_clicked', {
      surface: 'upload-limit-wall',
      plan: 'day_pass',
    });
    expect(track).toHaveBeenCalledWith('paywall_pass_clicked', {
      surface: 'upload-limit-wall',
      plan: 'day',
    });
  });

  it('leads the locked wall with the Semester Pass when the pass-first flag is on', () => {
    setUserLocals({
      ...loggedInData,
      features: { kiUI: false, limitWallPassFirst: true },
    } as ReturnType<typeof useUserLocals>['data']);
    mockUseCardUsage.mockReturnValue({
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    const semester = screen.getByRole('button', { name: /Semester Pass/ });
    const day = screen.getByRole('button', { name: /Day Pass/ });
    const plans = screen.getByRole('link', { name: 'See plans' });
    expect(
      semester.compareDocumentPosition(day) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      day.compareDocumentPosition(plans) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Day Pass/ })).toHaveLength(1);
    expect(screen.getByText('Pay once — no subscription')).toBeInTheDocument();
  });

  it('does not lock the form when the free user is under the limit', () => {
    setUserLocals(loggedInData);
    mockUseCardUsage.mockReturnValue({
      cards_used: 10,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    expect(
      screen.queryByText("You've used all 100 cards this month")
    ).not.toBeInTheDocument();
  });

  it('shows a single "Create a free account" CTA for anonymous users with no start_trial param', async () => {
    setUserLocals(anonymousData);
    stubLimitFetch('file_size');
    const container = await submitAndReachLimit();

    const registerLink = container.querySelector('a[href*="register"]');
    expect(registerLink).not.toBeNull();
    expect(registerLink?.textContent).toContain('Create a free account');
    expect(registerLink?.getAttribute('href')).toBe(
      '/register?redirect=/upload'
    );
    expect(fireEvent.click(registerLink as Element)).toBe(false);

    const dayPassBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.includes('Day Pass')
    );
    expect(dayPassBtn).toBeUndefined();
  });

  it('shows the account offer instead of the downloads line on an anonymous success', async () => {
    setUserLocals(anonymousData);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '5',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(
      await screen.findByText('This deck lives only on this device')
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/was saved to your downloads/)
    ).not.toBeInTheDocument();
  });

  const unverifiedUser = {
    id: 1,
    email: 'unverified@example.com',
    email_verified: false,
  };
  const paidLocals = {
    owner: 1,
    patreon: false,
    subscriber: true,
    subscriptionInfo: { active: true, email: '', linked_email: '' },
  };

  it.each([
    [
      'a free account with an unverified email',
      { ...loggedInData, user: unverifiedUser },
    ],
    [
      'a free account with a verified email',
      { ...loggedInData, user: { ...unverifiedUser, email_verified: true } },
    ],
    [
      'a paying subscriber with an unverified email',
      { ...loggedInData, user: unverifiedUser, locals: paidLocals },
    ],
    [
      'an Auto Sync subscriber with an unverified email',
      {
        ...loggedInData,
        user: unverifiedUser,
        locals: paidLocals,
        autoSyncActive: true,
      },
    ],
    [
      'a signed-in pass holder with an unverified email',
      {
        ...loggedInData,
        user: unverifiedUser,
        locals: {
          ...paidLocals,
          subscriptionInfo: { active: false, email: '', linked_email: '' },
          passKind: '7d',
          passExpiresAt: '2099-01-01T00:00:00.000Z',
          planSource: null,
        },
      },
    ],
  ])('shows %s no confirm-email card on success', async (_label, data) => {
    vi.mocked(track).mockClear();
    setUserLocals(data as unknown as ReturnType<typeof useUserLocals>['data']);
    stubPassUploadFetch();

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(
      await screen.findByText(/was saved to your downloads/)
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Get back to your decks from any device')
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Email me a link to sign in' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText('This deck lives only on this device')
    ).not.toBeInTheDocument();
    expect(vi.mocked(track)).not.toHaveBeenCalledWith(
      'account_offer_shown',
      expect.anything()
    );
  });

  function stubPassUploadFetch(): void {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '5',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );
  }

  async function submitAsSignedOutPassHolder(): Promise<void> {
    setUserLocals(anonymousData);
    globalThis.localStorage.setItem('2anki_pass_token', 'cs_kept');
    stubPassUploadFetch();
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
  }

  it('tells a signed-out pass holder the deck moves to My decks if they sign up before closing the browser', async () => {
    installLastDeckStoreForTests(createMemoryLastDeckStore(), 'lasting');
    document.cookie = 'anon_id=anon-kept';
    try {
      await submitAsSignedOutPassHolder();

      expect(
        await screen.findByText(
          'Sign up before you close this browser to add your latest deck to My decks'
        )
      ).toBeInTheDocument();
      expect(
        screen.queryByText('This deck lives only on this device')
      ).not.toBeInTheDocument();
    } finally {
      document.cookie = 'anon_id=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
      globalThis.localStorage.removeItem('2anki_pass_token');
    }
  });

  it('tells a signed-out guest without a pass the deck moves to My decks if they sign up before closing the browser', async () => {
    installLastDeckStoreForTests(createMemoryLastDeckStore(), 'lasting');
    document.cookie = 'anon_id=anon-free-guest';
    setUserLocals(anonymousData);
    stubPassUploadFetch();
    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const form = container.querySelector('form')!;
      await act(async () => {
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
      });

      expect(
        await screen.findByText(
          'Sign up before you close this browser to add your latest deck to My decks'
        )
      ).toBeInTheDocument();
      expect(
        screen.queryByText('This deck lives only on this device')
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: 'Save your decks, free' })
      ).toHaveAttribute('href', '/register?redirect=/upload');
    } finally {
      document.cookie = 'anon_id=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    }
  });

  it('offers a free account, not this deck, to a guest whose browser cannot keep the deck', async () => {
    document.cookie = 'anon_id=anon-free-no-store';
    setUserLocals(anonymousData);
    stubPassUploadFetch();
    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const form = container.querySelector('form')!;
      await act(async () => {
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
      });

      expect(
        await screen.findByText('This deck lives only on this device')
      ).toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: 'Create a free account' })
      ).toHaveAttribute('href', '/register?redirect=/upload');
      expect(
        screen.queryByRole('link', { name: 'Save your decks, free' })
      ).not.toBeInTheDocument();
    } finally {
      document.cookie = 'anon_id=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    }
  });

  it('keeps the guest notice for a pass holder whose browser cannot keep the deck past this page', async () => {
    document.cookie = 'anon_id=anon-no-store';
    try {
      await submitAsSignedOutPassHolder();

      expect(
        await screen.findByText('This deck lives only on this device')
      ).toBeInTheDocument();
      expect(
        screen.queryByText(
          'Sign up before you close this browser to add your latest deck to My decks'
        )
      ).not.toBeInTheDocument();
    } finally {
      document.cookie = 'anon_id=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
      globalThis.localStorage.removeItem('2anki_pass_token');
    }
  });

  it('shows the deck with the guest notice when the browser store never answers', async () => {
    installLastDeckStoreForTests(
      {
        save: () => new Promise<void>(() => {}),
        load: async () => null,
        clear: async () => {},
      },
      'lasting'
    );
    document.cookie = 'anon_id=anon-stuck-store';
    try {
      await submitAsSignedOutPassHolder();

      expect(
        await screen.findByText(
          'This deck lives only on this device',
          {},
          { timeout: 3000 }
        )
      ).toBeInTheDocument();
    } finally {
      document.cookie = 'anon_id=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
      globalThis.localStorage.removeItem('2anki_pass_token');
    }
  });

  it('keeps the guest notice for a pass holder whose browser blocks the anon_id cookie', async () => {
    installLastDeckStoreForTests(createMemoryLastDeckStore(), 'lasting');
    try {
      await submitAsSignedOutPassHolder();

      expect(
        await screen.findByText('This deck lives only on this device')
      ).toBeInTheDocument();
      expect(
        screen.queryByText(
          'Sign up before you close this browser to add your latest deck to My decks'
        )
      ).not.toBeInTheDocument();
    } finally {
      globalThis.localStorage.removeItem('2anki_pass_token');
    }
  });

  it('shows upgrade options and a Day Pass shortcut for a logged-in over-limit user', async () => {
    setUserLocals(loggedInData);
    stubLimitFetch('card_count');
    const container = await submitAndReachLimit();

    const upgradeLink = container.querySelector(
      'a[href*="/limit?ref=upload-limit-wall"]'
    );
    expect(upgradeLink).not.toBeNull();
    expect(upgradeLink?.textContent).toContain('See plans');

    const dayPassBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.includes('Day Pass')
    );
    expect(dayPassBtn).toBeDefined();
  });

  it('starts a Day Pass checkout and redirects on a url response', async () => {
    setUserLocals(loggedInData);
    const startPassCheckout = vi
      .fn()
      .mockResolvedValue({ url: 'https://checkout.stripe.com/pass' });
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout,
    } as unknown as ReturnType<typeof get2ankiApi>);
    const locationStub = { href: '', origin: 'http://localhost' } as Location;
    vi.stubGlobal('location', locationStub);
    stubLimitFetch('card_count');

    const container = await submitAndReachLimit();
    const dayPassBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.includes('Day Pass')
    ) as HTMLButtonElement;

    await act(async () => {
      fireEvent.click(dayPassBtn);
    });

    await waitFor(() => {
      expect(startPassCheckout).toHaveBeenCalledWith(
        '24h',
        undefined,
        'upload-limit-wall'
      );
      expect(locationStub.href).toBe('https://checkout.stripe.com/pass');
    });
  });

  it('shows an error and preserves the form when Day Pass checkout fails', async () => {
    setUserLocals(loggedInData);
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
    } as unknown as ReturnType<typeof get2ankiApi>);
    stubLimitFetch('card_count');

    const container = await submitAndReachLimit();
    const dayPassBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.includes('Day Pass')
    ) as HTMLButtonElement;

    await act(async () => {
      fireEvent.click(dayPassBtn);
    });

    await waitFor(() => {
      const errorEl = container.querySelector('[role="alert"]');
      expect(errorEl?.textContent).toMatch(/couldn't start checkout/i);
    });
    expect(container.querySelector('[class*="limitContent"]')).not.toBeNull();
  });

  it('keeps the sign-up-first row on a signed-out card limit wall when pass-first is off', async () => {
    setUserLocals(anonymousData);
    stubLimitFetch('card_count');
    const container = await submitAndReachLimit();
    expect(
      container.querySelector('a[href*="register"]')?.textContent
    ).toContain('Create a free account');
    expect(
      screen.queryByRole('button', { name: /Semester Pass/ })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Day Pass/ })
    ).not.toBeInTheDocument();
  });

  it('offers both passes on a card limit wall reached while the session is still loading', async () => {
    mockUseUserLocals.mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
      isError: false,
      refetch: vi.fn(),
    });
    stubLimitFetch('card_count');
    await submitAndReachLimit();
    const day = screen.getByRole('button', { name: /Get Day Pass/ });
    const semester = screen.getByRole('button', { name: /Get Semester Pass/ });
    expect(
      day.compareDocumentPosition(semester) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'See plans' })).toBeInTheDocument();
  });

  it('uses the file_size title when kind=file_size', async () => {
    setUserLocals(loggedInData);
    stubLimitFetch('file_size');
    const container = await submitAndReachLimit();
    const title = container.querySelector('[class*="limitTitle"]');
    expect(title?.textContent).toMatch(/100 MB/i);
  });

  it('gives the generic next step on a file_size wall the server sent for an unnamed file', async () => {
    setUserLocals(loggedInData);
    stubLimitFetch('file_size');
    const container = await submitAndReachLimit();
    expect(
      container.querySelector('[class*="limitDescription"]')?.textContent
    ).toBe(
      'Split it into smaller files and convert each one separately. Or upgrade for uploads up to about 10 GB.'
    );
  });

  it('says all 100 cards used when usage is at the cap', async () => {
    setUserLocals(loggedInData);
    mockUseCardUsage.mockReturnValue({
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    stubLimitFetch('card_count');
    const container = await submitAndReachLimit();
    const title = container.querySelector('[class*="limitTitle"]');
    expect(title?.textContent).toMatch(/used all 100 cards this month/i);
  });

  it('says over the free limit when usage is below the cap but the file exceeds it', async () => {
    setUserLocals(loggedInData);
    mockUseCardUsage.mockReturnValue({
      cards_used: 0,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    stubLimitFetch('card_count');
    const container = await submitAndReachLimit();
    const title = container.querySelector('[class*="limitTitle"]');
    expect(title?.textContent).toMatch(
      /over your free limit of 100 cards a month/i
    );
  });

  describe('when the refusal carries the usage', () => {
    const RESET = '2026-12-01T00%3A00%3A00.000Z';

    function limitTexts(container: HTMLElement) {
      return {
        title: container.querySelector('[class*="limitTitle"]')?.textContent,
        description: container.querySelector('[class*="limitDescription"]')
          ?.textContent,
      };
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-20T09:00:00.000Z'));
    });

    afterEach(async () => {
      vi.useRealTimers();
      await i18n.changeLanguage('en');
    });

    it('says the cards are used up, how many were made, and the reset date', async () => {
      setUserLocals(loggedInData);
      stubLimitFetch(`card_count&used=100&limit=100&reset_on=${RESET}`);

      const container = await submitAndReachLimit();

      expect(limitTexts(container)).toEqual({
        title: "You've used your 100 free cards this month.",
        description:
          "You've made 100 of 100. The limit resets on 1 December 2026. A plan lets you convert more now.",
      });
    });

    it('says the deck would go past the limit when cards are left', async () => {
      setUserLocals(loggedInData);
      stubLimitFetch(`card_count&used=80&limit=100&reset_on=${RESET}`);

      const container = await submitAndReachLimit();

      expect(limitTexts(container)).toEqual({
        title: 'This deck would go past your 100 free cards this month.',
        description:
          "You've made 80 of 100. The limit resets on 1 December 2026. A plan lets you convert more now.",
      });
    });

    it('names the at-once cap when a throwaway-email account is refused for it', async () => {
      setUserLocals(loggedInData);
      stubLimitFetch(
        `card_count&used=10&limit=100&reset_on=${RESET}&deck_cap=21`
      );

      const container = await submitAndReachLimit();

      expect(limitTexts(container)).toEqual({
        title:
          'That is more cards than a throwaway email address can convert at once.',
        description:
          'On a throwaway email address, you can convert up to 21 cards at once. Change your email address to convert more. A plan lets you convert more now.',
      });
    });

    it('takes the usage from the refusal, not the cached counter', async () => {
      setUserLocals(loggedInData);
      mockUseCardUsage.mockReturnValue({
        cards_used: 0,
        cards_limit: 100,
        unlimited: false,
        loading: false,
      });
      stubLimitFetch(`card_count&used=100&limit=100&reset_on=${RESET}`);

      const container = await submitAndReachLimit();

      expect(limitTexts(container).title).toBe(
        "You've used your 100 free cards this month."
      );
    });

    it('writes the wall and the date in German for a German reader', async () => {
      await i18n.changeLanguage('de');
      setUserLocals(loggedInData);
      stubLimitFetch(`card_count&used=100&limit=100&reset_on=${RESET}`);

      const container = await submitAndReachLimit();

      expect(limitTexts(container)).toEqual({
        title: 'Du hast diesen Monat deine 100 kostenlosen Karten genutzt.',
        description:
          'Du hast 100 von 100 erstellt. Das Limit wird am 1. Dezember 2026 zurückgesetzt. Mit einem Tarif kannst du jetzt mehr konvertieren.',
      });
    });

    it.each([
      ['no usage', 'card_count'],
      ['no reset date', 'card_count&used=100&limit=100'],
      [
        'a reset date that is not a date',
        'card_count&used=100&limit=100&reset_on=soon',
      ],
      [
        'a count that is not a number',
        `card_count&used=lots&limit=100&reset_on=${RESET}`,
      ],
      [
        'a count past the safe integers',
        `card_count&used=99999999999999999999999&limit=100&reset_on=${RESET}`,
      ],
      [
        'a limit over 100000',
        `card_count&used=100&limit=999999999&reset_on=${RESET}`,
      ],
      [
        'a count in exponent notation',
        `card_count&used=1e2&limit=100&reset_on=${RESET}`,
      ],
      [
        'a day that does not exist',
        'card_count&used=100&limit=100&reset_on=2026-02-30',
      ],
      [
        'a reset date years in the past',
        'card_count&used=100&limit=100&reset_on=2020-12-01',
      ],
      [
        'a reset date years ahead',
        'card_count&used=100&limit=100&reset_on=2031-12-01',
      ],
      [
        'a written reset date',
        'card_count&used=100&limit=100&reset_on=Dec%2025%202026',
      ],
      [
        'a reset date with an offset',
        'card_count&used=100&limit=100&reset_on=2026-12-01T00%3A00%3A00%2B14%3A00',
      ],
    ])(
      'falls back to the generic wall when the refusal has %s',
      async (_label, kind) => {
        setUserLocals(loggedInData);
        stubLimitFetch(kind);

        const container = await submitAndReachLimit();

        const { title, description } = limitTexts(container);
        expect(title).toBe(
          'This conversion is over your free limit of 100 cards a month'
        );
        expect(description).toBe(
          'Upgrade for no monthly cap, or wait until next month.'
        );
        expect(container.textContent).not.toMatch(
          /undefined|NaN|Invalid Date|\de\+/
        );
      }
    );

    it('keeps the sign-up copy for a signed-out visitor', async () => {
      setUserLocals(anonymousData);
      stubLimitFetch(`card_count&used=100&limit=100&reset_on=${RESET}`);

      const container = await submitAndReachLimit();

      expect(limitTexts(container).description).toBe(
        'Create a free account to start converting, or upgrade for no monthly cap.'
      );
    });

    it('keeps the plans link and the passes on the wall', async () => {
      setUserLocals(loggedInData);
      stubLimitFetch(`card_count&used=100&limit=100&reset_on=${RESET}`);

      const container = await submitAndReachLimit();

      expect(
        container.querySelector('a[href*="/limit?ref=upload-limit-wall"]')
          ?.textContent
      ).toContain('See plans');
      expect(
        screen.getByRole('button', { name: /Get Day Pass/ })
      ).toBeInTheDocument();
    });
  });

  describe('announces the title the wall shows', () => {
    const RESET = '2026-12-01T00%3A00%3A00.000Z';

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-20T09:00:00.000Z'));
    });

    afterEach(async () => {
      vi.useRealTimers();
      await i18n.changeLanguage('en');
    });

    function titleAndAnnouncement(container: HTMLElement) {
      return {
        title: container.querySelector('[class*="limitTitle"]')?.textContent,
        announced: container.querySelector('output[aria-live="polite"]')
          ?.textContent,
      };
    }

    const usedUp = () =>
      mockUseCardUsage.mockReturnValue({
        cards_used: 100,
        cards_limit: 100,
        unlimited: false,
        loading: false,
      });
    const cardsLeft = () =>
      mockUseCardUsage.mockReturnValue({
        cards_used: 0,
        cards_limit: 100,
        unlimited: false,
        loading: false,
      });
    const signedIn = () => setUserLocals(loggedInData);
    const signedOut = () => setUserLocals(anonymousData);

    it.each([
      [
        'a signed-in file over the size limit',
        'en',
        signedIn,
        'file_size',
        'This file is over the 100 MB limit',
      ],
      [
        'a signed-in file over the size limit',
        'de',
        signedIn,
        'file_size',
        'Diese Datei überschreitet das Limit von 100 MB',
      ],
      [
        'a signed-out file over the size limit',
        'en',
        signedOut,
        'file_size',
        'This file is over the 100 MB limit',
      ],
      [
        'a signed-out file over the size limit',
        'de',
        signedOut,
        'file_size',
        'Diese Datei überschreitet das Limit von 100 MB',
      ],
      [
        'a monthly limit used up, from the refusal',
        'en',
        signedIn,
        `card_count&used=100&limit=100&reset_on=${RESET}`,
        "You've used your 100 free cards this month.",
      ],
      [
        'a monthly limit used up, from the refusal',
        'de',
        signedIn,
        `card_count&used=100&limit=100&reset_on=${RESET}`,
        'Du hast diesen Monat deine 100 kostenlosen Karten genutzt.',
      ],
      [
        'a deck that would go past the monthly limit, from the refusal',
        'en',
        signedIn,
        `card_count&used=80&limit=100&reset_on=${RESET}`,
        'This deck would go past your 100 free cards this month.',
      ],
      [
        'a deck that would go past the monthly limit, from the refusal',
        'de',
        signedIn,
        `card_count&used=80&limit=100&reset_on=${RESET}`,
        'Dieser Stapel würde diesen Monat über deine 100 kostenlosen Karten gehen.',
      ],
      [
        'a monthly limit used up, from the card counter',
        'en',
        () => {
          signedIn();
          usedUp();
        },
        'card_count',
        "You've used all 100 cards this month",
      ],
      [
        'a monthly limit used up, from the card counter',
        'de',
        () => {
          signedIn();
          usedUp();
        },
        'card_count',
        'Du hast diesen Monat alle 100 Karten genutzt',
      ],
      [
        'a conversion over the free limit with cards left',
        'en',
        () => {
          signedIn();
          cardsLeft();
        },
        'card_count',
        'This conversion is over your free limit of 100 cards a month',
      ],
      [
        'a conversion over the free limit with cards left',
        'de',
        () => {
          signedIn();
          cardsLeft();
        },
        'card_count',
        'Diese Konvertierung überschreitet dein kostenloses Limit von 100 Karten pro Monat',
      ],
      [
        'a signed-out card limit',
        'en',
        signedOut,
        `card_count&used=100&limit=100&reset_on=${RESET}`,
        'This conversion is over your free limit of 100 cards a month',
      ],
      [
        'a signed-out card limit',
        'de',
        signedOut,
        `card_count&used=100&limit=100&reset_on=${RESET}`,
        'Diese Konvertierung überschreitet dein kostenloses Limit von 100 Karten pro Monat',
      ],
    ])(
      'for %s in %s',
      async (_wall, language, arrange, kind, expectedTitle) => {
        await i18n.changeLanguage(language);
        arrange();
        stubLimitFetch(kind);

        const container = await submitAndReachLimit();

        expect(titleAndAnnouncement(container)).toEqual({
          title: expectedTitle,
          announced: expectedTitle,
        });
      }
    );
  });

  it('offers both passes on the over-the-limit wall, Day Pass first, with plans and a different file', async () => {
    setUserLocals(loggedInData);
    mockUseCardUsage.mockReturnValue({
      cards_used: 0,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    stubLimitFetch('card_count');
    await submitAndReachLimit();
    const day = screen.getByRole('button', { name: /Get Day Pass/ });
    const semester = screen.getByRole('button', { name: /Get Semester Pass/ });
    expect(
      day.compareDocumentPosition(semester) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(day.className).toContain('primary');
    expect(
      screen.getByText('After paying, drop the file again to get every card.')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See plans' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Try a different file' })
    ).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Day Pass/ })).toHaveLength(1);
  });

  it('leads the over-the-limit wall with the Semester Pass when the pass-first flag is on', async () => {
    setUserLocals({
      ...loggedInData,
      features: { kiUI: false, limitWallPassFirst: true },
    } as ReturnType<typeof useUserLocals>['data']);
    mockUseCardUsage.mockReturnValue({
      cards_used: 0,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    stubLimitFetch('card_count');
    await submitAndReachLimit();
    const semester = screen.getByRole('button', { name: /Semester Pass/ });
    const day = screen.getByRole('button', { name: /Day Pass/ });
    expect(
      semester.compareDocumentPosition(day) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'See plans' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Day Pass/ })).toHaveLength(1);
  });

  it('leads a signed-out card limit wall (stale session) with the passes and keeps sign-up as text links', async () => {
    setUserLocals({
      ...anonymousData,
      features: { kiUI: false, limitWallPassFirst: true },
    } as ReturnType<typeof useUserLocals>['data']);
    stubLimitFetch('card_count');
    await submitAndReachLimit();
    const semester = screen.getByRole('button', { name: /Semester Pass/ });
    const signUp = screen.getByRole('link', { name: 'Create a free account' });
    const signIn = screen.getByRole('link', { name: 'Sign in' });
    expect(
      semester.compareDocumentPosition(signUp) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(signUp).toHaveAttribute('href', '/register?redirect=/upload');
    expect(fireEvent.click(signUp)).toBe(false);
    expect(signIn).toHaveAttribute('href', '/login?redirect=/upload');
    fireEvent.click(signIn);
    expect(track).toHaveBeenCalledWith('paywall_upgrade_clicked', {
      surface: 'upload-limit-wall',
      plan: 'sign_in',
    });
  });

  it('keeps the file-size wall unchanged when the pass-first flag is on', async () => {
    setUserLocals({
      ...anonymousData,
      features: { kiUI: false, limitWallPassFirst: true },
    } as ReturnType<typeof useUserLocals>['data']);
    stubLimitFetch('file_size');
    const container = await submitAndReachLimit();
    expect(
      container.querySelector('a[href*="register"]')?.textContent
    ).toContain('Create a free account');
    expect(
      screen.queryByRole('button', { name: /Semester Pass/ })
    ).not.toBeInTheDocument();
  });

  it.each([true, false])(
    'explains an unreachable Day Pass checkout on the signed-in file-size wall (pass-first %s)',
    async (limitWallPassFirst) => {
      setUserLocals({
        ...loggedInData,
        features: { kiUI: false, limitWallPassFirst },
      } as ReturnType<typeof useUserLocals>['data']);
      mockGet2ankiApi.mockReturnValue({
        startPassCheckout: vi.fn().mockRejectedValue(new TypeError('offline')),
      } as unknown as ReturnType<typeof get2ankiApi>);
      stubLimitFetch('file_size');
      await submitAndReachLimit();

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /Get Day Pass/ }));
      });

      expect(await screen.findByRole('alert')).toHaveTextContent(
        "Couldn't start checkout. Check your connection and try again."
      );
    }
  );

  it('says to confirm the email when a Day Pass on the file-size wall is refused', async () => {
    setUserLocals({
      ...loggedInData,
      features: { kiUI: false, limitWallPassFirst: false },
    } as ReturnType<typeof useUserLocals>['data']);
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({
        status: 'conflict',
        code: 'confirm_address',
        expiresAt: null,
      }),
    } as unknown as ReturnType<typeof get2ankiApi>);
    stubLimitFetch('file_size');
    await submitAndReachLimit();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Get Day Pass/ }));
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A plan is already billed to this email. Confirm this email with a sign-in link, then try again.'
    );
  });

  it('navigates to /limit?kind=anonymous on an anonymous limit redirect', async () => {
    setUserLocals(anonymousData);
    const locationStub = { href: '', origin: 'http://localhost' } as Location;
    vi.stubGlobal('location', locationStub);
    stubLimitFetch('anonymous' as 'file_size');

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      expect(locationStub.href).toBe('/limit?kind=anonymous');
    });
    expect(container.querySelector('[class*="limitContent"]')).toBeNull();
  });

  it('keeps the card count on the anonymous limit redirect when the pass-first flag is on', async () => {
    setUserLocals({
      ...anonymousData,
      features: { kiUI: false, limitWallPassFirst: true },
    } as ReturnType<typeof useUserLocals>['data']);
    const locationStub = { href: '', origin: 'http://localhost' } as Location;
    vi.stubGlobal('location', locationStub);
    stubLimitFetch('anonymous&cards=184');

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      expect(locationStub.href).toBe('/limit?kind=anonymous&cards=184');
    });
  });

  it('decodes a URL-encoded filename for display', async () => {
    setUserLocals(loggedInData);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: true,
        url: 'http://localhost/limit?kind=card_count',
        status: 200,
        headers: new Headers({}),
        blob: () => Promise.resolve(new Blob([])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const file = new File(['x'], 'notes%2Fchapter.pdf', {
      type: 'application/pdf',
    });
    Object.defineProperty(fileInput, 'files', {
      value: [file],
      configurable: true,
    });

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() => {
      const filename = container.querySelector('[class*="limitFilename"]');
      expect(filename?.textContent).toContain('notes/chapter.pdf');
    });
    expect(
      container.querySelector('[class*="limitFilename"]')?.hasAttribute('title')
    ).toBe(false);
  });

  describe('Notion Markdown guardrail', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    function selectMarkdownFile(container: HTMLElement) {
      const fileInput = container.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement;
      const file = new File(['# notes'], 'notes.md', {
        type: 'text/markdown',
      });
      Object.defineProperty(fileInput, 'files', {
        value: [file],
        configurable: true,
      });
      return fileInput;
    }

    function setInputFile(fileInput: HTMLInputElement, file: File) {
      Object.defineProperty(fileInput, 'files', {
        value: [file],
        configurable: true,
      });
    }

    function pendingFetch() {
      return vi.fn().mockImplementation(() => new Promise(() => {}));
    }

    it('shows the guardrail and fires upload_guardrail_shown', async () => {
      const trackMock = vi.mocked(track);
      trackMock.mockClear();
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const fileInput = selectMarkdownFile(container);
      await act(async () => {
        fireEvent.change(fileInput);
      });
      await waitFor(() => {
        const title = container.querySelector('[class*="validationTitle"]');
        expect(title?.textContent).toBe('Notion Markdown drops your toggles');
      });
      expect(trackMock).toHaveBeenCalledWith('upload_guardrail_shown', {
        kind: 'markdown',
      });
    });

    it('announces the guardrail title in the polite live region', async () => {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const fileInput = selectMarkdownFile(container);
      await act(async () => {
        fireEvent.change(fileInput);
      });
      await waitFor(() => {
        const live = container.querySelector('output[aria-live="polite"]');
        expect(live?.textContent).toContain(
          'Notion Markdown drops your toggles'
        );
      });
    });

    it('fires upload_guardrail_overridden and submits on Convert anyway', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'X-Card-Count': '3',
        }),
        blob: () => Promise.resolve(new Blob(['deck'])),
      });
      vi.stubGlobal('fetch', fetchMock);
      const trackMock = vi.mocked(track);
      trackMock.mockClear();
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const fileInput = selectMarkdownFile(container);
      fileInput.removeAttribute('required');
      await act(async () => {
        fireEvent.change(fileInput);
      });
      const button = await screen.findByText('Convert anyway');
      await act(async () => {
        fireEvent.click(button);
      });
      expect(trackMock).toHaveBeenCalledWith('upload_guardrail_overridden', {
        kind: 'markdown',
      });
      await waitFor(() => {
        const uploadCalls = fetchMock.mock.calls.filter(
          ([url]) => url === '/api/upload/file'
        );
        expect(uploadCalls).toHaveLength(1);
      });
    });

    it('does not submit again when a file is picked mid-conversion', async () => {
      const fetchMock = pendingFetch();
      vi.stubGlobal('fetch', fetchMock);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const fileInput = container.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement;
      fileInput.removeAttribute('required');
      setInputFile(fileInput, new File(['deck'], 'first.docx'));
      fireEvent.change(fileInput);
      await act(async () => {});
      setInputFile(fileInput, new File(['deck'], 'second.docx'));
      fireEvent.change(fileInput);
      await act(async () => {});
      const uploadCalls = fetchMock.mock.calls.filter(
        ([url]) => url === '/api/upload/file'
      );
      expect(uploadCalls).toHaveLength(1);
    });

    it('does not fire upload_guardrail_shown while a conversion is in flight', async () => {
      const fetchMock = pendingFetch();
      vi.stubGlobal('fetch', fetchMock);
      const trackMock = vi.mocked(track);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const fileInput = container.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement;
      fileInput.removeAttribute('required');
      setInputFile(fileInput, new File(['deck'], 'first.docx'));
      fireEvent.change(fileInput);
      await act(async () => {});
      trackMock.mockClear();
      setInputFile(
        fileInput,
        new File(['# notes'], 'notes.md', { type: 'text/markdown' })
      );
      fireEvent.change(fileInput);
      await act(async () => {});
      const impressions = trackMock.mock.calls.filter(
        ([event]) => event === 'upload_guardrail_shown'
      );
      expect(impressions).toEqual([]);
    });
  });

  describe('internet shortcut and icon guardrail', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    const payingData = {
      user: { id: 3, email: 'paying@example.com' },
      locals: {
        owner: 3,
        patreon: false,
        subscriber: true,
        subscriptionInfo: { active: true, email: '', linked_email: '' },
      },
      linked_email: '',
    } as unknown as ReturnType<typeof useUserLocals>['data'];

    const passHolderData = {
      user: { id: 7, email: 'learner@example.com' },
      locals: {
        owner: 7,
        patreon: false,
        subscriber: true,
        passKind: '120d',
        planSource: null,
      },
      features: {},
    } as unknown as ReturnType<typeof useUserLocals>['data'];

    const notionShortcut = () =>
      new File(
        ['[InternetShortcut]\r\nURL=https://www.notion.so/Biology-1\r\n'],
        'Biology.url'
      );

    function stubPendingFetch() {
      const fetchMock = vi.fn().mockImplementation(() => new Promise(() => {}));
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    }

    function fileInputOf(container: HTMLElement) {
      return container.querySelector('input[type="file"]') as HTMLInputElement;
    }

    async function pick(container: HTMLElement, file: File) {
      const fileInput = fileInputOf(container);
      Object.defineProperty(fileInput, 'files', {
        value: [file],
        configurable: true,
      });
      await act(async () => {
        fireEvent.change(fileInput);
      });
    }

    async function drop(container: HTMLElement, file: File) {
      Object.defineProperty(fileInputOf(container), 'files', {
        value: null,
        writable: true,
        configurable: true,
      });
      const event = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', {
        value: { items: [], files: [file] },
      });
      await act(async () => {
        document.body.dispatchEvent(event);
      });
    }

    async function expectNotionOffer(
      container: HTMLElement,
      fetchMock: ReturnType<typeof vi.fn>
    ) {
      const link = await screen.findByRole('link', {
        name: 'Convert from Notion',
      });
      expect(link.getAttribute('href')).toBe('/notion');
      expect(
        container.querySelector('[class*="validationTitle"]')?.textContent
      ).toBe('That is a link to a Notion page');
      expect(screen.queryByText('Convert anyway')).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Pick a different file' })
      ).toBeInTheDocument();
      expect(vi.mocked(track)).toHaveBeenCalledWith('upload_guardrail_shown', {
        kind: 'internet_shortcut_notion',
      });
      expect(
        fetchMock.mock.calls.filter(([url]) => url === '/api/upload/file')
      ).toHaveLength(0);
    }

    it.each([
      ['a signed-out visitor', anonymousData],
      ['a signed-in free user', loggedInData],
      ['a paying subscriber', payingData],
      ['a pass holder', passHolderData],
    ])(
      'offers %s the Notion route when a picked shortcut links to a Notion page',
      async (_population, data) => {
        setUserLocals(data);
        const fetchMock = stubPendingFetch();
        vi.mocked(track).mockClear();
        const { container } = renderUploadForm(
          <UploadForm setErrorMessage={vi.fn()} />
        );
        await pick(container, notionShortcut());
        await expectNotionOffer(container, fetchMock);
      }
    );

    it('offers the Notion route when the shortcut is dropped on the page', async () => {
      setUserLocals(anonymousData);
      const fetchMock = stubPendingFetch();
      vi.mocked(track).mockClear();
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      await drop(container, notionShortcut());
      await expectNotionOffer(container, fetchMock);
    });

    it('takes the visitor to the Notion page picker when they follow the offer', async () => {
      setUserLocals(loggedInData);
      stubPendingFetch();
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const { container } = render(
        <MemoryRouter initialEntries={['/upload']}>
          <QueryClientProvider client={queryClient}>
            <Routes>
              <Route
                path="/upload"
                element={<UploadForm setErrorMessage={vi.fn()} />}
              />
              <Route path="/notion" element={<p>Notion page picker</p>} />
            </Routes>
          </QueryClientProvider>
        </MemoryRouter>
      );
      await pick(container, notionShortcut());
      fireEvent.click(
        await screen.findByRole('link', { name: 'Convert from Notion' })
      );
      expect(await screen.findByText('Notion page picker')).toBeInTheDocument();
    });

    it('offers the Notion route on the home page sample form', async () => {
      setUserLocals(anonymousData);
      const fetchMock = stubPendingFetch();
      vi.mocked(track).mockClear();
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} sample />
      );
      await pick(container, notionShortcut());
      await expectNotionOffer(container, fetchMock);
    });

    it('names a dropped icon file as an icon and uploads nothing', async () => {
      setUserLocals(anonymousData);
      const fetchMock = stubPendingFetch();
      vi.mocked(track).mockClear();
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      await drop(
        container,
        new File([new Uint8Array([0, 0, 1, 0])], 'favicon.ico')
      );
      await waitFor(() => {
        expect(
          container.querySelector('[class*="validationTitle"]')?.textContent
        ).toBe('That is an icon, not your notes');
      });
      expect(screen.queryByText('Convert anyway')).toBeNull();
      expect(
        screen.queryByRole('link', { name: 'Convert from Notion' })
      ).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Pick a different file' })
      ).toBeInTheDocument();
      expect(vi.mocked(track)).toHaveBeenCalledWith('upload_guardrail_shown', {
        kind: 'icon',
      });
      expect(
        fetchMock.mock.calls.filter(([url]) => url === '/api/upload/file')
      ).toHaveLength(0);
    });
  });
});

describe('UploadForm network-failure retry', () => {
  beforeEach(() => {
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    showSignedOutVisitor();
  });

  afterEach(() => {
    delete (globalThis as AnalyticsGlobals).gtag;
    delete (globalThis as AnalyticsGlobals).hj;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    mockUseUserLocals.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
  });

  // The account read answered for a signed-out visitor, so a dropped upload
  // still has a known sender to try again as.
  function showSignedOutVisitor() {
    const signedOutVisitor = { user: null, locals: {} };
    mockUseUserLocals.mockReturnValue({
      data: signedOutVisitor,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn().mockResolvedValue({
        data: signedOutVisitor,
        status: 'success',
        isError: false,
      }),
    } as unknown as ReturnType<typeof useUserLocals>);
  }

  function successResponse() {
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

  function selectFile(container: HTMLElement, name: string, sizeBytes: number) {
    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const file = new File(['x'], name, { type: 'application/pdf' });
    Object.defineProperty(file, 'size', { value: sizeBytes });
    Object.defineProperty(fileInput, 'files', {
      value: [file],
      configurable: true,
    });
    fileInput.removeAttribute('required');
    return fileInput;
  }

  async function submitForm(container: HTMLElement) {
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
  }

  const SMALL = 2 * 1024 * 1024;
  const LARGE = 20 * 1024 * 1024;

  it('keeps the file selected on a network failure and re-submits it on Try again without a new pick', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(successResponse());
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const fileInput = selectFile(container, 'big.pdf', SMALL);

    await submitForm(container);

    const retry = await screen.findByRole('button', { name: 'Try again' });

    Object.defineProperty(fileInput, 'files', {
      value: [],
      configurable: true,
    });

    fireEvent.click(retry);

    await waitFor(() => {
      const uploadCalls = fetchMock.mock.calls.filter(
        ([url]) => url === '/api/upload/file'
      );
      expect(uploadCalls).toHaveLength(2);
    });
    const retryCall = fetchMock.mock.calls.filter(
      ([url]) => url === '/api/upload/file'
    )[1];
    const body = retryCall[1].body as FormData;
    expect((body.get('pakker') as File).name).toBe('big.pdf');
    expect(track).toHaveBeenCalledWith(
      'upload_submitted',
      expect.objectContaining({
        input_format: 'pdf',
        trigger: 'retry',
        retry: true,
      })
    );

    expect(
      await screen.findByText(
        'No empty backs, no stray characters. Ready for Anki.'
      )
    ).toBeInTheDocument();
  });

  it('keeps AI off on Try again for a signed-out visitor with a leftover key', async () => {
    globalThis.localStorage.removeItem('2anki_pass_token');
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(successResponse());
    vi.stubGlobal('fetch', fetchMock);

    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      selectFile(container, 'notes.pdf', SMALL);
      await submitForm(container);

      const retry = await screen.findByRole('button', { name: 'Try again' });
      fireEvent.click(retry);

      await waitFor(() => {
        const uploadCalls = fetchMock.mock.calls.filter(
          ([url]) => url === '/api/upload/file'
        );
        expect(uploadCalls).toHaveLength(2);
      });
      const retryBody = fetchMock.mock.calls.filter(
        ([url]) => url === '/api/upload/file'
      )[1][1].body as FormData;
      expect(retryBody.get('claude-ai-flashcards')).toBe('false');
    } finally {
      globalThis.localStorage.removeItem('claude-ai-flashcards');
    }
  });

  it('shows big-file copy when the failed upload is 10 MB or larger', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'lectures.zip', LARGE);

    await submitForm(container);

    expect(
      await screen.findByText("Your upload didn't finish")
    ).toBeInTheDocument();
    const body = container.querySelector('[class*="errorBody"]');
    expect(body?.textContent).toContain('This is a big file');
    expect(body?.textContent).toContain('split it into smaller files');
  });

  it('shows small-file copy when the failed upload is under 10 MB', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'notes.pdf', SMALL);

    await submitForm(container);

    expect(
      await screen.findByText("Couldn't upload your file")
    ).toBeInTheDocument();
    const body = container.querySelector('[class*="errorBody"]');
    expect(body?.textContent).toContain(
      'The connection dropped before the file finished'
    );
  });

  it('hides the "Talk it through" chat toggle on a network failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'notes.pdf', SMALL);

    await submitForm(container);

    await screen.findByRole('button', { name: 'Try again' });
    expect(
      container.querySelector('button[aria-controls="error-state-chat-panel"]')
    ).toBeNull();
  });

  it('Choose a different file returns to the drop zone and clears the input', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const fileInput = selectFile(container, 'notes.pdf', SMALL);

    await submitForm(container);

    const chooseDifferent = await screen.findByRole('button', {
      name: 'Choose a different file',
    });
    fireEvent.click(chooseDifferent);

    expect(screen.getByText('Choose files')).toBeInTheDocument();
    expect(fileInput.value).toBe('');
  });

  it('marks a repeat network failure retry:true without re-firing the server-owned upload_started track', async () => {
    // upload_started is server-owned (UploadService.ts fires it unconditionally
    // on every request that reaches handleUpload, retries included) - a
    // client-side track('upload_started') here would double-count a
    // successful retry and, worse, record a "ghost start" if the retry's own
    // multipart body times out before ever reaching the server.
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    const fetchMock = vi
      .fn()
      .mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'notes.pdf', SMALL);

    await submitForm(container);

    const retry = await screen.findByRole('button', { name: 'Try again' });
    trackMock.mockClear();
    fireEvent.click(retry);

    await waitFor(() => {
      const failed = trackMock.mock.calls.filter(
        ([name]) => name === 'upload_failed'
      );
      expect(failed).toHaveLength(1);
      expect(failed[0][1]).toMatchObject({ reason: 'network', retry: true });
    });
    expect(trackMock).not.toHaveBeenCalledWith(
      'upload_started',
      expect.anything()
    );
  });
});

describe('UploadForm reattach recovery', () => {
  beforeEach(() => {
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    globalThis.sessionStorage.clear();
  });

  afterEach(() => {
    delete (globalThis as AnalyticsGlobals).gtag;
    delete (globalThis as AnalyticsGlobals).hj;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    globalThis.sessionStorage.clear();
  });

  function selectFile(container: HTMLElement, name: string) {
    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const file = new File(['x'], name, { type: 'application/pdf' });
    Object.defineProperty(fileInput, 'files', {
      value: [file],
      configurable: true,
    });
    fileInput.removeAttribute('required');
    return fileInput;
  }

  async function submitForm(container: HTMLElement) {
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
  }

  it('persists the in-flight filename while the upload request is pending', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => new Promise(() => {}))
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    expect(globalThis.sessionStorage.getItem('upload_pending_filename')).toBe(
      'biochem.pdf'
    );
  });

  it('clears the pending filename once the server responds', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          'X-Card-Count': '5',
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    await waitFor(() =>
      expect(
        globalThis.sessionStorage.getItem('upload_pending_filename')
      ).toBeNull()
    );
  });

  it('keeps the pending filename after a dropped connection so a reload can recover it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    await screen.findByRole('button', { name: 'Try again' });
    expect(globalThis.sessionStorage.getItem('upload_pending_filename')).toBe(
      'biochem.pdf'
    );
  });

  it('keeps the sent file on this device while the request is pending', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => new Promise(() => {}))
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    const pending = await getPendingUploadStore().load();
    expect(pending).toMatchObject({ filename: 'biochem.pdf', ownerId: null });
    expect(pending?.files.map((file) => file.name)).toEqual(['biochem.pdf']);
  });

  it('ties a guest file kept on this device to the browser session that sent it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => new Promise(() => {}))
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    const pending = await getPendingUploadStore().load();
    expect(pending?.browserSession).toMatch(/^[0-9a-f-]{36}$/);
    expect(pending?.browserSession).toBe(browserSessionForGuestRecord());
  });

  it('forgets the sent file once the server responds', async () => {
    vi.stubGlobal('fetch', okApkgFetch());
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:deck');

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    await waitFor(async () =>
      expect(await getPendingUploadStore().load()).toBeNull()
    );
  });

  it('forgets the sent file when the server rejects it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: () => Promise.resolve({ message: 'Bad file' }),
        text: () => Promise.resolve('{"message":"Bad file"}'),
      })
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    await waitFor(async () =>
      expect(await getPendingUploadStore().load()).toBeNull()
    );
  });

  it('keeps the sent file after a dropped connection, since the deck may still arrive', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    await screen.findByRole('button', { name: 'Try again' });
    expect(await getPendingUploadStore().load()).toMatchObject({
      filename: 'biochem.pdf',
    });
  });

  it('offers nothing and keeps the file when the account lookup failed', async () => {
    await savePending('biochem.pdf');
    mockUseUserLocals.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error('down'),
      isError: true,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    await act(async () => {});

    expect(
      screen.queryByRole('button', { name: 'Continue' })
    ).not.toBeInTheDocument();
    expect(await getPendingUploadStore().load()).toMatchObject({
      filename: 'biochem.pdf',
    });
    mockUseUserLocals.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
  });

  it('warns before the page unloads while the upload is in flight', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => new Promise(() => {}))
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const idleUnload = new Event('beforeunload', { cancelable: true });
    globalThis.dispatchEvent(idleUnload);
    expect(idleUnload.defaultPrevented).toBe(false);

    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    const busyUnload = new Event('beforeunload', { cancelable: true });
    globalThis.dispatchEvent(busyUnload);
    expect(busyUnload.defaultPrevented).toBe(true);
  });

  async function savePending(name: string, ownerId: number | null = null) {
    const savedBeforePagesWasRetired = {
      files: [new File(['x'], name, { type: 'application/pdf' })],
      filename: name,
      sizeBytes: 1,
      submittedAt: Date.now(),
      recoveryToken: ownerId == null ? 'token-1' : null,
      ownerId,
      browserSession: browserSessionForGuestRecord() ?? undefined,
      pdfPageRange: '2-4',
      aiFlag: null,
    };
    await getPendingUploadStore().save(savedBeforePagesWasRetired);
  }

  it('never offers a file an account left behind to the next signed-out visitor', async () => {
    await savePending('private-notes.pdf', 42);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    await waitFor(async () =>
      expect(await getPendingUploadStore().load()).toBeNull()
    );
    expect(screen.queryByText(/private-notes\.pdf/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Continue' })
    ).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('offers to continue a file that did not finish uploading before the reload', async () => {
    await savePending('biochem.pdf');
    const fetchMock = vi.fn().mockImplementation(() => new Promise(() => {}));
    vi.stubGlobal('fetch', fetchMock);

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      await screen.findByText("biochem.pdf didn't finish uploading.")
    ).toBeInTheDocument();
    expect(track).toHaveBeenCalledWith('upload_resume_shown', {
      state: 'continue',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/upload/file',
        expect.objectContaining({ method: 'post' })
      )
    );
    const body = fetchMock.mock.calls[0][1].body as FormData;
    expect((body.get('pakker') as File).name).toBe('biochem.pdf');
    expect(body.get('pdf-page-range')).toBeNull();
    expect(track).toHaveBeenCalledWith('upload_resume_clicked');
  });

  it('keeps the unfinished file name out of session recordings', async () => {
    await savePending('synthetic-notes.pdf');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => new Promise(() => {}))
    );

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      (
        await screen.findByText("synthetic-notes.pdf didn't finish uploading.")
      ).closest('[data-hj-suppress]')
    ).not.toBeNull();
  });

  it('sends nothing when the pending file was cleared in another tab', async () => {
    await savePending('biochem.pdf');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    const continueButton = await screen.findByRole('button', {
      name: 'Continue',
    });
    await getPendingUploadStore().clear();
    fireEvent.click(continueButton);

    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/upload/file',
      expect.anything()
    );
  });

  it('forgets the file when the user dismisses the offer', async () => {
    await savePending('biochem.pdf');

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));

    expect(
      screen.queryByText("biochem.pdf didn't finish uploading.")
    ).not.toBeInTheDocument();
    await waitFor(async () =>
      expect(await getPendingUploadStore().load()).toBeNull()
    );
  });

  it('hands back the deck the server already made instead of converting again', async () => {
    await savePending('biochem.pdf');
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:recovered');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getUploads: vi.fn().mockResolvedValue([]),
      getAnonymousRecoveredDeck: vi.fn().mockResolvedValue(new Blob(['APKG'])),
    } as unknown as ReturnType<typeof get2ankiApi>);

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    const link = await screen.findByRole('link', { name: 'Download deck' });
    expect(link).toHaveAttribute('href', 'blob:recovered');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledWith('upload_resume_shown', {
      state: 'ready',
    });
    expect(await getPendingUploadStore().load()).toBeNull();
  });

  it('asks to re-attach the file when only its name survived the reload', async () => {
    globalThis.sessionStorage.setItem('upload_pending_filename', 'big.zip');

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    const banner = (await screen.findByText(/Re-attach/)).closest(
      '[role="status"]'
    ) as HTMLElement;
    expect(banner.textContent).toContain('big.zip');
    expect(banner.textContent).toContain('to convert');
    expect(track).toHaveBeenCalledWith('upload_reattach_shown');
  });

  it('tells the page the zone is busy while it asks to re-attach a file', async () => {
    globalThis.sessionStorage.setItem('upload_pending_filename', 'big.zip');

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    await screen.findByText(/Re-attach/);
    await waitFor(() => expect(readUploadZoneActivity()).toBe('busy'));
  });

  it('shows no offer when nothing was pending', async () => {
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    await act(async () => {});
    expect(screen.queryByText(/Re-attach/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Continue' })
    ).not.toBeInTheDocument();
    expect(track).not.toHaveBeenCalledWith(
      'upload_resume_shown',
      expect.anything()
    );
  });

  it('keeps the re-attach file name out of session recordings', async () => {
    globalThis.sessionStorage.setItem(
      'upload_pending_filename',
      'synthetic-notes.zip'
    );

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      (await screen.findByText('synthetic-notes.zip')).closest(
        '[data-hj-suppress]'
      )
    ).not.toBeNull();
  });
});

describe('UploadForm signed-in deck recovery', () => {
  const authedData = {
    user: { id: 1 },
    locals: {
      owner: 1,
      patreon: false,
      subscriber: false,
      subscriptionInfo: { active: false, email: '', linked_email: '' },
    },
    linked_email: '',
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  beforeEach(() => {
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    globalThis.sessionStorage.clear();
    mockUseUserLocals.mockReturnValue({
      data: authedData,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    });
  });

  afterEach(() => {
    delete (globalThis as AnalyticsGlobals).gtag;
    delete (globalThis as AnalyticsGlobals).hj;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    globalThis.sessionStorage.clear();
  });

  function selectFile(container: HTMLElement, name: string) {
    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const file = new File(['x'], name, { type: 'application/pdf' });
    Object.defineProperty(fileInput, 'files', {
      value: [file],
      configurable: true,
    });
    fileInput.removeAttribute('required');
    return fileInput;
  }

  async function submitForm(container: HTMLElement) {
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
  }

  function makeUpload() {
    return {
      id: '1',
      size_mb: 1,
      owner: 1,
      key: 'recovered-key',
      filename: 'biochem',
      object_id: 'obj-1',
      created_at: new Date().toISOString(),
      source: null,
    };
  }

  it('finds the deck in My Decks after a reload instead of offering to send it again', async () => {
    await getPendingUploadStore().save({
      files: [new File(['x'], 'biochem.pdf', { type: 'application/pdf' })],
      filename: 'biochem.pdf',
      sizeBytes: 1,
      submittedAt: Date.now() - 5_000,
      recoveryToken: null,
      ownerId: 1,
      aiFlag: null,
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getHeldDeck: vi.fn().mockResolvedValue(null),
      getUploads: vi.fn().mockResolvedValue([makeUpload()]),
    } as unknown as ReturnType<typeof get2ankiApi>);

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    const link = await screen.findByRole('link', { name: 'Download deck' });
    expect(link).toHaveAttribute('href', '/api/download/u/recovered-key');
    expect(
      screen.queryByRole('button', { name: 'Continue' })
    ).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/upload/file',
      expect.anything()
    );
  });

  it('recovers a signed-in deck from My Decks when the response is lost', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getHeldDeck: vi.fn().mockResolvedValue(null),
      getUploads: vi.fn().mockResolvedValue([makeUpload()]),
    } as unknown as ReturnType<typeof get2ankiApi>);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    const link = await screen.findByRole('link', { name: 'Download deck' });
    expect(link).toHaveAttribute('href', '/api/download/u/recovered-key');
    expect(
      screen.queryByRole('button', { name: 'Try again' })
    ).not.toBeInTheDocument();
    expect(
      globalThis.sessionStorage.getItem('upload_pending_filename')
    ).toBeNull();
  });

  it('keeps checking My Decks while the deck is built, and says it will be there', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );
    vi.mocked(dropWaitDelays).mockReturnValueOnce([0, 0]);
    const getUploads = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([makeUpload()]);
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getHeldDeck: vi.fn().mockResolvedValue(null),
      getUploads,
    } as unknown as ReturnType<typeof get2ankiApi>);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    const link = await screen.findByRole('link', { name: 'Download deck' });
    expect(link).toHaveAttribute('href', '/api/download/u/recovered-key');
    expect(getUploads).toHaveBeenCalledTimes(3);
  });

  it('falls back to the retry state when My Decks has no matching deck', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getHeldDeck: vi.fn().mockResolvedValue(null),
      getUploads: vi.fn().mockResolvedValue([]),
    } as unknown as ReturnType<typeof get2ankiApi>);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    await screen.findByRole('button', { name: 'Try again' });
    expect(
      screen.queryByRole('link', { name: 'Download deck' })
    ).not.toBeInTheDocument();
  });
});

describe('UploadForm anonymous deck recovery', () => {
  const anonymousData = {
    user: null,
    locals: {
      owner: 0,
      patreon: false,
      subscriber: false,
      subscriptionInfo: { active: false, email: '', linked_email: '' },
    },
    linked_email: '',
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  beforeEach(() => {
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    globalThis.sessionStorage.clear();
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:recovered');
    mockUseUserLocals.mockReturnValue({
      data: anonymousData,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    });
  });

  afterEach(() => {
    delete (globalThis as AnalyticsGlobals).gtag;
    delete (globalThis as AnalyticsGlobals).hj;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    globalThis.sessionStorage.clear();
  });

  function selectFile(container: HTMLElement, name: string) {
    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const file = new File(['x'], name, { type: 'application/pdf' });
    Object.defineProperty(fileInput, 'files', {
      value: [file],
      configurable: true,
    });
    fileInput.removeAttribute('required');
    return fileInput;
  }

  async function submitForm(container: HTMLElement) {
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
  }

  function stubApi(getAnonymousRecoveredDeck: ReturnType<typeof vi.fn>) {
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getHeldDeck: vi.fn().mockResolvedValue(null),
      getAnonymousRecoveredDeck,
    } as unknown as ReturnType<typeof get2ankiApi>);
  }

  function uploadToken(fetchMock: ReturnType<typeof vi.fn>): string | null {
    const call = fetchMock.mock.calls.find(
      ([url]) => url === '/api/upload/file'
    );
    const headers = call?.[1]?.headers as Record<string, string> | undefined;
    return headers?.['X-Recovery-Token'] ?? null;
  }

  it('sends a recovery token and fetches the stored deck when the response is lost', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);
    const getAnonymousRecoveredDeck = vi
      .fn()
      .mockResolvedValue(new Blob(['apkg']));
    stubApi(getAnonymousRecoveredDeck);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    const link = await screen.findByRole('link', { name: 'Download deck' });
    expect(link).toHaveAttribute('href', 'blob:recovered');
    const token = uploadToken(fetchMock);
    expect(token).toMatch(/^[0-9a-f-]{36}$/);
    expect(getAnonymousRecoveredDeck).toHaveBeenCalledWith(token);
    expect(
      screen.getByText(
        "Your download didn't finish. Your deck is ready. Download it now; we only keep it for a day."
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Try again' })
    ).not.toBeInTheDocument();
  });

  it('keeps the guest notice for a pass holder whose lost response is recovered, since no deck is kept to move', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );
    stubApi(vi.fn().mockResolvedValue(new Blob(['apkg'])));
    globalThis.localStorage.setItem('2anki_pass_token', 'cs_lost_response');
    document.cookie = 'anon_id=anon-lost';

    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      selectFile(container, 'biochem.pdf');
      await submitForm(container);

      await screen.findByRole('link', { name: 'Download deck' });
      expect(
        screen.getByText('This deck lives only on this device')
      ).toBeInTheDocument();
      expect(
        screen.queryByText(
          'Sign up before you close this browser to add your latest deck to My decks'
        )
      ).not.toBeInTheDocument();
    } finally {
      document.cookie = 'anon_id=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
      globalThis.localStorage.removeItem('2anki_pass_token');
    }
  });

  it('keeps looking through a busy-storage answer, then shows the deck', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );
    vi.mocked(dropWaitDelays).mockReturnValueOnce([0, 0, 0]);
    const getAnonymousRecoveredDeck = vi
      .fn()
      .mockRejectedValueOnce(new RecoveryStorageBusyError())
      .mockRejectedValueOnce(new RecoveryStorageBusyError())
      .mockResolvedValueOnce(new Blob(['apkg']));
    stubApi(getAnonymousRecoveredDeck);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    const link = await screen.findByRole('link', { name: 'Download deck' });
    expect(link).toHaveAttribute('href', 'blob:recovered');
    expect(getAnonymousRecoveredDeck).toHaveBeenCalledTimes(3);
  });

  it('keeps looking while the server finishes the deck, then shows it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );
    vi.mocked(dropWaitDelays).mockReturnValueOnce([0, 0, 0]);
    const getAnonymousRecoveredDeck = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(new Blob(['apkg']));
    stubApi(getAnonymousRecoveredDeck);
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    const link = await screen.findByRole('link', { name: 'Download deck' });
    expect(link).toHaveAttribute('href', 'blob:recovered');
    expect(getAnonymousRecoveredDeck).toHaveBeenCalledTimes(3);
    expect(
      screen.queryByRole('button', { name: 'Try again' })
    ).not.toBeInTheDocument();
    expect(trackMock).toHaveBeenCalledWith(
      'upload_failed',
      expect.objectContaining({
        reason: 'network',
        recovered: true,
        trigger: 'wait',
      })
    );
  });

  it('tells the visitor the deck is still being built and lets them stop waiting', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );
    vi.mocked(dropWaitDelays).mockReturnValueOnce([60_000]);
    stubApi(vi.fn().mockResolvedValue(null));

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    expect(
      await screen.findByText(
        "Your connection dropped, but we're still building your deck. Keep this tab open and it will appear here."
      )
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop waiting' }));

    await screen.findByRole('button', { name: 'Try again' });
    expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull();
  });

  it('records no upload failure when the page is closed while waiting', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );
    vi.mocked(dropWaitDelays).mockReturnValueOnce([60_000]);
    stubApi(vi.fn().mockResolvedValue(null));
    const trackMock = vi.mocked(track);

    const { container, unmount } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);
    await screen.findByRole('button', { name: 'Stop waiting' });
    trackMock.mockClear();

    unmount();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(trackMock).not.toHaveBeenCalledWith(
      'upload_failed',
      expect.anything()
    );
  });

  it('falls back to the retry state when no deck was stored', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );
    stubApi(vi.fn().mockResolvedValue(null));

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    await screen.findByRole('button', { name: 'Try again' });
    expect(
      screen.queryByRole('link', { name: 'Download deck' })
    ).not.toBeInTheDocument();
  });

  it('fetches a copy that finished after the drop when the user taps Try again', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);
    const getAnonymousRecoveredDeck = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(new Blob(['apkg']));
    stubApi(getAnonymousRecoveredDeck);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    const link = await screen.findByRole('link', { name: 'Download deck' });
    expect(link).toHaveAttribute('href', 'blob:recovered');
    const token = uploadToken(fetchMock);
    expect(getAnonymousRecoveredDeck).toHaveBeenNthCalledWith(2, token);
    const uploads = fetchMock.mock.calls.filter(
      ([url]) => url === '/api/upload/file'
    );
    expect(uploads).toHaveLength(1);
  });

  it('re-uploads with the same token when Try again finds no copy', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);
    stubApi(vi.fn().mockResolvedValue(null));

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    await waitFor(() => {
      const uploads = fetchMock.mock.calls.filter(
        ([url]) => url === '/api/upload/file'
      );
      expect(uploads).toHaveLength(2);
    });
    const tokens = fetchMock.mock.calls
      .filter(([url]) => url === '/api/upload/file')
      .map(
        ([, init]) =>
          (init.headers as Record<string, string>)['X-Recovery-Token']
      );
    expect(tokens[1]).toBe(tokens[0]);
  });

  it('falls back to the retry state when the recovery lookup itself fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );
    stubApi(vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'biochem.pdf');
    await submitForm(container);

    await screen.findByRole('button', { name: 'Try again' });
  });
});

describe('UploadForm thin-deck notice', () => {
  const payingData = {
    user: { id: 1, email: 'learner@example.com' },
    locals: { owner: 1, patreon: false, subscriber: true },
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  const freeSignedInData = {
    user: { id: 2, email: 'free@example.com' },
    locals: { owner: 2, patreon: false, subscriber: false },
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  const anonymousData = {
    user: null,
    locals: { owner: 0, patreon: false, subscriber: false },
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  function setUserLocals(data: ReturnType<typeof useUserLocals>['data']) {
    mockUseUserLocals.mockReturnValue({
      data,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    });
  }

  beforeEach(() => {
    vi.mocked(track).mockClear();
    mockUseCardUsage.mockReturnValue(null);
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
      getUploads: vi.fn().mockResolvedValue([]),
      getCheckoutPrices: vi.fn().mockResolvedValue(null),
      getHeldDeck: vi.fn().mockResolvedValue(null),
    } as unknown as ReturnType<typeof get2ankiApi>);
  });

  afterEach(() => {
    setUserLocals(undefined);
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
      getUploads: vi.fn().mockResolvedValue([]),
      getCheckoutPrices: vi.fn().mockResolvedValue(null),
    } as unknown as ReturnType<typeof get2ankiApi>);
    vi.unstubAllGlobals();
  });

  function stubSuccess(headers: Record<string, string>) {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          ...headers,
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );
  }

  function uploadFile(container: HTMLElement, filename: string) {
    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(fileInput, 'files', {
      value: [new File(['x'], filename)],
      configurable: true,
    });
    const form = container.querySelector('form')!;
    return act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
  }

  it('shows the paid-AI copy for an anonymous thin PDF deck', async () => {
    setUserLocals(anonymousData);
    stubSuccess({ 'X-Card-Count': '2' });

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadFile(container, 'notes.pdf');

    expect(
      await screen.findByText(
        'Only 2 cards came from this file. AI can write more cards from it on a paid plan.'
      )
    ).toBeInTheDocument();
    expect(vi.mocked(track)).toHaveBeenCalledWith('thin_deck_notice_shown', {
      reason: 'fewCardsPaidAi',
      cards: 2,
      skipped: 0,
      surface: 'upload',
    });
  });

  it('shows the paid-AI copy for a free signed-in thin TXT deck', async () => {
    setUserLocals(freeSignedInData);
    stubSuccess({ 'X-Card-Count': '1' });

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadFile(container, 'notes.txt');

    expect(
      await screen.findByText(
        'Only 1 card came from this file. AI can write more cards from it on a paid plan.'
      )
    ).toBeInTheDocument();
  });

  it('shows the turn-on copy for a paying user with AI off and some credits left', async () => {
    setUserLocals(payingData);
    stubSuccess({ 'X-Card-Count': '2' });
    const deckFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) =>
        url === '/api/ai/credits'
          ? Promise.resolve(
              new Response(
                JSON.stringify({
                  credits: 12,
                  used: 288,
                  allowance: 300,
                  usable: true,
                  windowEnd: null,
                  resets: 'period',
                }),
                {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }
              )
            )
          : deckFetch(url, init)
      )
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadFile(container, 'notes.pdf');

    expect(
      await screen.findByText(
        'Only 2 cards came from this file. Turn on AI cards above and convert again to get more.'
      )
    ).toBeInTheDocument();
    expect(vi.mocked(track)).toHaveBeenCalledWith('thin_deck_notice_shown', {
      reason: 'fewCards',
      cards: 2,
      skipped: 0,
      surface: 'upload',
    });
  });

  it('shows the turn-on copy for a paying user once a failed credits read has finished', async () => {
    setUserLocals(payingData);
    stubSuccess({ 'X-Card-Count': '2' });
    const deckFetch = globalThis.fetch;
    const fetchMock = vi.fn((url: string, init?: RequestInit) =>
      url === '/api/ai/credits'
        ? Promise.resolve(new Response('', { status: 500 }))
        : deckFetch(url, init)
    );
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadFile(container, 'notes.pdf');

    expect(
      await screen.findByText(
        'Only 2 cards came from this file. Turn on AI cards above and convert again to get more.'
      )
    ).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([url]) => url === '/api/ai/credits').length
    ).toBeGreaterThan(0);
  });

  function stubCreditsAnswer(answer: () => Promise<Response>) {
    stubSuccess({ 'X-Card-Count': '2' });
    const deckFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) =>
        url === '/api/ai/credits' ? answer() : deckFetch(url, init)
      )
    );
  }

  const TURN_ON_COPY =
    'Only 2 cards came from this file. Turn on AI cards above and convert again to get more.';

  // Fake time moves only when a test moves it, in small steps, so a slow
  // machine cannot run the two-second wait out early.
  async function stepUntil(found: () => boolean) {
    for (let step = 0; step < 300 && !found(); step += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
    }
  }

  async function showThinPdfDeckUnderFakeTime() {
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadFile(container, 'notes.pdf');
    await stepUntil(
      () => screen.queryByRole('button', { name: 'Make another deck' }) != null
    );
    expect(
      screen.getByRole('button', { name: 'Make another deck' })
    ).toBeInTheDocument();
  }

  it('shows the turn-on copy for a paying user whose credits read has not answered within two seconds', async () => {
    setUserLocals(payingData);
    stubCreditsAnswer(() => new Promise<Response>(() => {}));
    vi.useFakeTimers();
    try {
      await showThinPdfDeckUnderFakeTime();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1900);
      });
      expect(screen.queryByText(/came from this file/)).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(screen.getByText(TURN_ON_COPY)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the turn-on copy, shown once, when a credits read that outlasted the wait answers with no credits left', async () => {
    setUserLocals(payingData);
    let answerCredits: (response: Response) => void = () => undefined;
    stubCreditsAnswer(
      () =>
        new Promise<Response>((resolve) => {
          answerCredits = resolve;
        })
    );
    vi.useFakeTimers();
    try {
      await showThinPdfDeckUnderFakeTime();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      expect(screen.getByText(TURN_ON_COPY)).toBeInTheDocument();

      await act(async () => {
        answerCredits(
          new Response(
            JSON.stringify({
              credits: 0,
              used: 300,
              allowance: 300,
              usable: true,
              windowEnd: null,
              resets: 'period',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
        await vi.advanceTimersByTimeAsync(200);
      });

      expect(screen.getByText(TURN_ON_COPY)).toBeInTheDocument();
      expect(
        vi
          .mocked(track)
          .mock.calls.filter(([name]) => name === 'thin_deck_notice_shown')
      ).toEqual([
        [
          'thin_deck_notice_shown',
          { reason: 'fewCards', cards: 2, skipped: 0, surface: 'upload' },
        ],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives a paying user whose plan has no AI allowance the turn-on copy, with no zero line or buy button', async () => {
    setUserLocals(payingData);
    stubCreditsAnswer(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            credits: 0,
            used: 0,
            allowance: 0,
            usable: false,
            windowEnd: null,
            resets: 'month',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadFile(container, 'notes.pdf');

    expect(
      await screen.findByText(
        'Only 2 cards came from this file. Turn on AI cards above and convert again to get more.'
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Buy 250 credits/ })
    ).toBeNull();
  });

  it('hides the notice when AI cards are already on', async () => {
    setUserLocals(payingData);
    stubSuccess({ 'X-Card-Count': '2' });

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn />
    );
    await uploadFile(container, 'notes.pdf');

    await screen.findByRole('button', { name: 'Make another deck' });
    expect(screen.queryByText(/came from this file/)).toBeNull();
  });

  it('hides the notice when the monthly limit held cards back', async () => {
    setUserLocals(freeSignedInData);
    stubSuccess({ 'X-Card-Count': '2', 'X-Cards-Held-Back': '5' });

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadFile(container, 'notes.pdf');

    await screen.findByRole('button', { name: 'Make another deck' });
    expect(screen.queryByText(/came from this file/)).toBeNull();
  });

  it('hides the notice when a PDF makes three or more cards', async () => {
    setUserLocals(anonymousData);
    stubSuccess({ 'X-Card-Count': '5' });

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadFile(container, 'notes.pdf');

    await screen.findByRole('button', { name: 'Make another deck' });
    expect(screen.queryByText(/came from this file/)).toBeNull();
  });

  it('hides the notice for a thin non-PDF or TXT upload', async () => {
    setUserLocals(anonymousData);
    stubSuccess({ 'X-Card-Count': '2' });

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadFile(container, 'notes.zip');

    await screen.findByRole('button', { name: 'Make another deck' });
    expect(screen.queryByText(/came from this file/)).toBeNull();
  });

  it('hides the notice for a thin Kindle clippings file', async () => {
    setUserLocals(anonymousData);
    stubSuccess({ 'X-Card-Count': '2' });

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadFile(container, 'My Clippings.txt');

    await screen.findByRole('button', { name: 'Make another deck' });
    expect(screen.queryByText(/came from this file/)).toBeNull();
  });
});

describe('UploadForm deck result and resends of kept files', () => {
  const passHolder = {
    user: { id: 7, email: 'learner@example.com' },
    locals: {
      owner: 7,
      patreon: false,
      subscriber: true,
      passKind: '120d',
      planSource: null,
    },
    features: {},
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  const otherPassHolder = {
    user: { id: 9, email: 'next@example.com' },
    locals: {
      owner: 9,
      patreon: false,
      subscriber: true,
      passKind: '120d',
      planSource: null,
    },
    features: {},
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  const payingWithoutAccount = {
    user: null,
    locals: { owner: 0, patreon: false, subscriber: true, passKind: '24h' },
    features: {},
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  const signedOutWithAiPreview = {
    user: null,
    locals: { owner: 0, patreon: false, subscriber: false },
    features: {},
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  const freeSignedIn = {
    user: { id: 8, email: 'free@example.com' },
    locals: { owner: 8, patreon: false, subscriber: false },
    features: {},
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  const signedOut = {
    user: null,
    locals: { owner: 0, patreon: false, subscriber: false },
    features: {},
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  const trackMock = vi.mocked(track);

  let readLocalsAgain: Mock = vi.fn();

  const answered = (data: ReturnType<typeof useUserLocals>['data']) => ({
    data,
    status: 'success',
    isError: false,
  });

  function setUserLocals(data: ReturnType<typeof useUserLocals>['data']) {
    readLocalsAgain = vi.fn().mockResolvedValue(answered(data));
    mockUseUserLocals.mockReturnValue({
      data,
      isLoading: false,
      error: null,
      isError: false,
      refetch: readLocalsAgain,
    });
  }

  // Another account signs in from another tab, and this window has not
  // noticed: its locals still show the old account until the page reads them
  // again, which then answers with the new one.
  function signInElsewhere(
    next: ReturnType<typeof useUserLocals>['data'] = otherPassHolder
  ) {
    readLocalsAgain.mockImplementation(async () => {
      setUserLocals(next);
      return answered(next);
    });
  }

  // The next read of the account fails: React Query keeps the last data and
  // reports the error.
  function failAccountRead() {
    readLocalsAgain.mockResolvedValue({
      data: passHolder,
      status: 'error',
      isError: true,
    });
  }

  // The next read of the account answers only when released.
  function holdAccountRead(): () => void {
    let release = () => {};
    readLocalsAgain.mockReturnValue(
      new Promise((resolve) => {
        release = () => resolve(answered(passHolder));
      })
    );
    return () => release();
  }

  function jsonAnswer(
    status: number,
    body: unknown,
    headers: Record<string, string> = {}
  ) {
    return {
      redirected: false,
      status,
      clone: () => ({ json: () => Promise.resolve(body) }),
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(JSON.stringify(body)),
      headers: new Headers({ 'Content-Type': 'application/json', ...headers }),
    };
  }

  // The session the server says an upload ran under.
  const sentBy = (owner: string) => ({ 'X-Upload-Owner': owner });

  // The page's first account read failed for good, so it has no account
  // data; the next read answers with `next`.
  function accountReadFailed(next: ReturnType<typeof useUserLocals>['data']) {
    readLocalsAgain = vi.fn(async () => {
      setUserLocals(next);
      return answered(next);
    });
    mockUseUserLocals.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error('locals'),
      isError: true,
      refetch: readLocalsAgain,
    } as unknown as ReturnType<typeof useUserLocals>);
  }

  const emptyExport = {
    code: 'empty_export',
    message: 'No cards were found in this file.',
    filename: 'notes.html',
    docsLink: '/documentation/help/common-problems',
    empty_reason: 'no_toggles',
  };

  const pdfQuestion = jsonAnswer(409, {
    code: 'choose_pdf_mode',
    reason: 'no_text',
    page_count: 14,
  });

  const networkDrop = new TypeError('Failed to fetch');

  async function tapPdfQuestionAi(
    container: HTMLElement
  ): Promise<HTMLElement> {
    await submitFiles(container, ['scan.pdf']);
    return screen.findByRole('button', { name: 'Make cards with AI' });
  }

  function deckResponse(cards: number, headers: Record<string, string> = {}) {
    return {
      redirected: false,
      status: 200,
      headers: new Headers({
        'Content-Type': 'application/octet-stream',
        'File-Name': encodeURIComponent('lecture.apkg'),
        'X-Card-Count': String(cards),
        ...headers,
      }),
      blob: () => Promise.resolve(new Blob(['apkg'])),
    };
  }

  function creditsResponse(credits: number): Response {
    return new Response(
      JSON.stringify({
        credits,
        used: 1500 - credits,
        allowance: 1500,
        usable: true,
        windowEnd: null,
        resets: 'pass',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }

  const asyncJobAccepted = {
    redirected: false,
    status: 202,
    headers: new Headers({ 'Content-Type': 'application/json' }),
  };

  type UploadAnswer =
    | ReturnType<typeof deckResponse>
    | typeof asyncJobAccepted
    | ReturnType<typeof jsonAnswer>
    | Error
    | Promise<never>;

  function stubServer(answers: UploadAnswer[], credits = 1347): Mock {
    const pending = [...answers];
    const fetchMock = vi.fn((url: string) => {
      if (url === '/api/ai/credits') {
        return Promise.resolve(creditsResponse(credits));
      }
      if (url === '/api/upload/file' || url === '/api/upload/dropbox') {
        const answer = pending.length > 1 ? pending.shift() : pending[0];
        if (answer instanceof Promise) return answer;
        return answer instanceof Error
          ? Promise.reject(answer)
          : Promise.resolve(answer);
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  function stubLeavingPage() {
    const locationStub = { href: '', origin: 'http://localhost', search: '' };
    vi.stubGlobal('location', locationStub);
    return locationStub;
  }

  const needsPassword = {
    redirected: false,
    status: 400,
    headers: new Headers({ 'Content-Type': 'application/json' }),
    clone: () => ({
      json: () =>
        Promise.resolve({
          error: 'needs_password',
          reason: 'missing_password',
        }),
    }),
  };

  function stubLockedPdfServer(unlockedCards: number): Mock {
    const fetchMock = vi.fn((url: string) => {
      if (url === '/api/ai/credits') {
        return Promise.resolve(creditsResponse(1347));
      }
      if (url === '/api/upload/file') {
        return Promise.resolve(needsPassword);
      }
      if (url === '/api/upload/retry-with-credential') {
        return Promise.resolve(deckResponse(unlockedCards));
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  async function unlockWithPassword() {
    fireEvent.change(await screen.findByLabelText('PDF password'), {
      target: { value: 'open-sesame' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    });
  }

  const callsTo = (fetchMock: Mock, url: string) =>
    fetchMock.mock.calls.filter(([calledUrl]) => calledUrl === url);

  const eventsNamed = (event: string) =>
    trackMock.mock.calls.filter(([name]) => name === event);

  const OTHER_ACCOUNT_LINE =
    "You're signed in to a different account now. Choose the file again to convert it there.";
  const SIGNED_OUT_LINE =
    "You're signed out now. Choose the file again to convert it here.";
  const SIGNED_IN_LINE =
    "You're signed in now. Choose the file again to save it to your account.";
  const CHECKING = "Checking who's signed in";
  const SENDER_UNKNOWN =
    "Couldn't tell which account sent this file, so nothing was sent. Choose the file again.";
  const UNCONFIRMED =
    "Couldn't confirm which account you're signed in to, so nothing was sent. Check your connection and try again.";

  // One QueryClient for the whole test, so a re-render with a new AI toggle
  // or a new account keeps the cache the page already had.
  function renderFormKeepingCache(aiOn: boolean) {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const tree = (nextAiOn: boolean) => (
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <UploadForm setErrorMessage={vi.fn()} aiOn={nextAiOn} />
        </QueryClientProvider>
      </MemoryRouter>
    );
    const view = render(tree(aiOn));
    return {
      ...view,
      rerenderWithAi: (nextAiOn: boolean) => view.rerender(tree(nextAiOn)),
    };
  }

  async function submitFiles(
    container: HTMLElement,
    files: Array<string | File>
  ) {
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: files.map((file) =>
        typeof file === 'string' ? new File(['x'], file) : file
      ),
      configurable: true,
    });
    input.removeAttribute('required');
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
  }

  async function settle() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
  }

  beforeEach(() => {
    trackMock.mockClear();
    mockUseCardUsage.mockReturnValue(null);
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
      getUploads: vi.fn().mockResolvedValue([]),
      getHeldDeck: vi.fn().mockResolvedValue(null),
      getCheckoutPrices: vi.fn().mockResolvedValue(null),
    } as unknown as ReturnType<typeof get2ankiApi>);
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem('claude-ai-flashcards', 'false');
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:deck');
    setUserLocals(passHolder);
  });

  afterEach(() => {
    setUserLocals(undefined);
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
      getUploads: vi.fn().mockResolvedValue([]),
    } as unknown as ReturnType<typeof get2ankiApi>);
    globalThis.localStorage.clear();
    vi.unstubAllGlobals();
  });

  const RETIRED_REBUILD_EVENTS: ReadonlySet<string> = new Set([
    'upload_ai_rebuild_shown',
    'upload_ai_rebuild_clicked',
  ]);
  const retiredRebuildEvents = () =>
    trackMock.mock.calls.filter(([name]) => RETIRED_REBUILD_EVENTS.has(name));

  async function expectNormalDeckResult(fetchMock: Mock) {
    expect(
      (await screen.findAllByText('Your deck is ready: 64 cards.')).length
    ).toBeGreaterThan(0);
    expect(
      screen.getByRole('button', { name: 'Make another deck' })
    ).toBeInTheDocument();
    expect(globalThis.URL.createObjectURL).toHaveBeenCalled();
    await settle();
    expect(
      screen.queryByRole('button', { name: 'Rebuild with AI' })
    ).toBeNull();
    expect(screen.queryByText(/made without AI/)).toBeNull();
    expect(retiredRebuildEvents()).toEqual([]);
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
  }

  it.each([
    [
      'a 120-day pass holder',
      {
        owner: 7,
        patreon: false,
        subscriber: true,
        passKind: '120d',
        planSource: null,
      },
    ],
    [
      'a Stripe subscriber',
      { owner: 7, patreon: false, subscriber: true, planSource: 'stripe' },
    ],
    [
      'a lifetime account',
      { owner: 7, patreon: true, subscriber: false, planSource: 'lifetime' },
    ],
    [
      'an Apple Pro account',
      {
        owner: 7,
        patreon: false,
        subscriber: true,
        passKind: 'unlimited',
        planSource: 'apple',
      },
    ],
  ])(
    'gives %s converting a PDF with AI off its deck and the normal result, with no Claude rebuild offer',
    async (_population, locals) => {
      setUserLocals({
        user: { id: 7, email: 'learner@example.com' },
        locals,
        features: {},
      } as unknown as ReturnType<typeof useUserLocals>['data']);
      const fetchMock = stubServer([deckResponse(64)]);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      await submitFiles(container, ['lecture.pdf']);

      await expectNormalDeckResult(fetchMock);
    }
  );

  it.each(['slides.pptx', 'slides.ppt', 'LECTURE.PDF'])(
    'gives a pass holder converting %s with AI off its deck and the normal result, with no Claude rebuild offer',
    async (filename) => {
      const fetchMock = stubServer([deckResponse(64)]);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      await submitFiles(container, [filename]);

      await expectNormalDeckResult(fetchMock);
    }
  );

  it.each([
    { who: 'a signed-in free account', user: freeSignedIn },
    { who: 'a signed-out visitor', user: signedOut },
  ])(
    'gives $who converting a PDF its deck and the normal result, with no Claude rebuild offer',
    async ({ user }) => {
      setUserLocals(user);
      const fetchMock = stubServer([deckResponse(64)]);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      await submitFiles(container, ['lecture.pdf']);

      await expectNormalDeckResult(fetchMock);
    }
  );

  it('sends a pass holder converting a PDF with AI on to the background job with AI on', async () => {
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    const locationStub = stubLeavingPage();
    const fetchMock = stubServer([asyncJobAccepted]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn />
    );
    await submitFiles(container, ['lecture.pdf']);

    await waitFor(() => expect(locationStub.href).toBe('/downloads?started=1'));
    const uploads = callsTo(fetchMock, '/api/upload/file');
    expect(uploads).toHaveLength(1);
    const sent = uploads[0][1].body as FormData;
    expect(sent.getAll('claude-ai-flashcards')).toEqual(['true']);
    expect(retiredRebuildEvents()).toEqual([]);
  });

  it.each([
    { credits: 25, balance: 'a low balance of 25 credits' },
    { credits: 1347, balance: 'plenty of credits' },
  ])(
    'tells a paying account with $balance to turn on AI cards on a thin PDF deck',
    async ({ credits }) => {
      const fetchMock = stubServer([deckResponse(2)], credits);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      await submitFiles(container, ['notes.pdf']);

      expect(
        await screen.findByText(
          'Only 2 cards came from this file. Turn on AI cards above and convert again to get more.'
        )
      ).toBeInTheDocument();
      expect(callsTo(fetchMock, '/api/ai/credits').length).toBeGreaterThan(0);
      expect(
        screen.queryByRole('button', { name: 'Rebuild with AI' })
      ).toBeNull();
      expect(retiredRebuildEvents()).toEqual([]);
    }
  );

  it('refreshes the AI credits and the gift balance once a deck is made', async () => {
    stubServer([deckResponse(12)]);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const { container } = render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
        </QueryClientProvider>
      </MemoryRouter>
    );
    await submitFiles(container, ['notes.md']);

    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: AI_GIFT_QUERY_KEY })
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['aiCredits'] });
  });

  it('says only how many cards came on a thin PDF deck once the plan has no AI credits left', async () => {
    const fetchMock = stubServer([deckResponse(2)], 0);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['notes.pdf']);

    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/ai/credits').length).toBeGreaterThan(0)
    );
    expect(
      await screen.findByText(
        'Only 2 cards came from this file. AI can write more cards from it with AI credits.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Buy 250 credits for $5' })
    ).toBeInTheDocument();
    await settle();
    expect(screen.queryByText(/Turn on AI cards above/)).toBeNull();
  });

  it('keeps the turn-on notice on a thin .txt deck', async () => {
    stubServer([deckResponse(1)]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['notes.txt']);

    expect(
      await screen.findByText(
        'Only 1 card came from this file. Turn on AI cards above and convert again to get more.'
      )
    ).toBeInTheDocument();
  });

  it('sends the Day Pass token with a password unlock, as the upload does', async () => {
    storePassToken('cs_unlock_pass');
    const fetchMock = stubLockedPdfServer(40);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['locked.pdf']);
    await unlockWithPassword();

    await screen.findByRole('button', { name: 'Make another deck' });
    const [, init] = callsTo(fetchMock, '/api/upload/retry-with-credential')[0];
    expect((init as RequestInit).headers).toEqual({
      'X-Pass-Token': 'cs_unlock_pass',
    });
  });

  it('asks for the password again when the unlock fails on the server', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url === '/api/ai/credits') {
        return Promise.resolve(creditsResponse(1347));
      }
      if (url === '/api/upload/file') {
        return Promise.resolve(needsPassword);
      }
      if (url === '/api/upload/retry-with-credential') {
        return Promise.resolve(new Response(null, { status: 500 }));
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['locked.pdf']);
    await unlockWithPassword();

    expect(
      await screen.findByText(
        "That didn't open the file. Check for typos and try again."
      )
    ).toBeInTheDocument();
    expect(screen.getByLabelText('PDF password')).toBeInTheDocument();
  });

  function stubUnlockAnswer(body: unknown, status: number) {
    const fetchMock = vi.fn((url: string) => {
      if (url === '/api/ai/credits') {
        return Promise.resolve(creditsResponse(1347));
      }
      if (url === '/api/upload/file') {
        return Promise.resolve(needsPassword);
      }
      if (url === '/api/upload/retry-with-credential') {
        return Promise.resolve(new Response(JSON.stringify(body), { status }));
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    vi.stubGlobal('fetch', fetchMock);
  }

  it.each([
    [
      'a PDF the server cannot read',
      400,
      'pdf_processing_failed',
      'We could not read this PDF.',
      /We couldn't read this PDF\./,
    ],
    [
      'an empty deck',
      400,
      'unknown',
      'No cards found in your upload.',
      'No cards found in your upload.',
    ],
    [
      'Claude declining the file',
      400,
      'unknown',
      'Claude declined this file.',
      'Claude declined this file.',
    ],
    [
      'a deck writer crash',
      500,
      'unknown',
      'Something broke on our end.',
      'Something broke on our end.',
    ],
  ])(
    'leaves the unlock step and shows the failure copy for %s',
    async (_failure, status, code, message, shown) => {
      stubUnlockAnswer({ code, message }, status);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      await submitFiles(container, ['locked.pdf']);
      await unlockWithPassword();

      expect(await screen.findByText(shown)).toBeInTheDocument();
      expect(screen.queryByLabelText('PDF password')).toBeNull();
      expect(
        screen.queryByText(
          "That didn't open the file. Check for typos and try again."
        )
      ).toBeNull();
    }
  );

  it.each([
    ['a zip', ['notes.zip']],
    ['a zip picked beside a PDF', ['notes.zip', 'other.pdf']],
  ])('offers no prompt for a locked PDF inside %s', async (_pick, files) => {
    setUserLocals(payingWithoutAccount);
    const fetchMock = stubLockedPdfServer(40);
    const respond = fetchMock.getMockImplementation() as (
      url: string
    ) => Promise<Response>;
    fetchMock.mockImplementation((url: string) =>
      url === '/api/upload/file'
        ? Promise.resolve(
            new Response(
              JSON.stringify({
                error: 'needs_password',
                reason: 'missing_password',
                filename: 'inside.pdf',
              }),
              { status: 400 }
            )
          )
        : respond(url)
    );
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn />
    );
    await submitFiles(container, files);

    expect(
      await screen.findByText(/This PDF is password-protected\./)
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('PDF password')).toBeNull();
  });

  it('shows the localized locked copy when the retry cannot read a locked PDF', async () => {
    stubUnlockAnswer(
      { code: 'password_protected_pdf', message: 'English server copy.' },
      400
    );
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['locked.pdf']);
    await unlockWithPassword();

    expect(
      await screen.findByText(/This PDF is password-protected\./)
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('PDF password')).toBeNull();
  });

  it('unlocks the PDF the server named when two PDFs were picked', async () => {
    const fetchMock = stubLockedPdfServer(40);
    const lockedAnswer = new Response(
      JSON.stringify({
        error: 'needs_password',
        reason: 'missing_password',
        filename: 'locked.pdf',
      }),
      { status: 400 }
    );
    const respond = fetchMock.getMockImplementation() as (
      url: string
    ) => Promise<Response>;
    fetchMock.mockImplementation((url: string) =>
      url === '/api/upload/file'
        ? Promise.resolve(lockedAnswer.clone())
        : respond(url)
    );
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['open.pdf', 'locked.pdf']);
    await unlockWithPassword();

    await screen.findByRole('button', { name: 'Make another deck' });
    const [, init] = callsTo(fetchMock, '/api/upload/retry-with-credential')[0];
    expect(((init as RequestInit).body as FormData).get('file')).toMatchObject({
      name: 'locked.pdf',
    });
  });

  it('unlocks the locked PDF when it was picked after another file', async () => {
    const fetchMock = stubLockedPdfServer(40);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['notes.md', 'locked.pdf']);
    await unlockWithPassword();

    await screen.findByRole('button', { name: 'Make another deck' });
    const [, init] = callsTo(fetchMock, '/api/upload/retry-with-credential')[0];
    expect(((init as RequestInit).body as FormData).get('file')).toMatchObject({
      name: 'locked.pdf',
    });
  });

  it('leaves the unlock step with the too-large copy when the retry is over its size cap', async () => {
    stubUnlockAnswer({ code: 'too_large', message: 'File too large.' }, 413);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['locked.pdf']);
    await unlockWithPassword();

    expect(
      await screen.findByText(/This file is too large to convert in one go\./)
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('PDF password')).toBeNull();
  });

  const paidAccount = (
    locals: Record<string, unknown>,
    account: Record<string, unknown> = {}
  ) =>
    ({
      user: { id: 7, email: 'learner@example.com' },
      locals: { owner: 7, patreon: false, subscriber: true, ...locals },
      features: {},
      ...account,
    }) as unknown as ReturnType<typeof useUserLocals>['data'];

  it.each([
    { population: 'a pass holder', data: () => passHolder, aiOn: false },
    {
      population: 'a Pro subscriber',
      data: () => paidAccount({ planSource: 'stripe' }),
      aiOn: false,
    },
    {
      population: 'an Auto Sync subscriber',
      data: () =>
        paidAccount({ planSource: 'stripe' }, { autoSyncActive: true }),
      aiOn: false,
    },
    {
      population: 'a lifetime holder',
      data: () => paidAccount({ patreon: true, subscriber: false }),
      aiOn: false,
    },
    {
      population: 'a signed-in free account',
      data: () => freeSignedIn,
      aiOn: false,
    },
    { population: 'a signed-out visitor', data: () => signedOut, aiOn: false },
    {
      population: 'a signed-out visitor who chose AI',
      data: () => signedOut,
      aiOn: true,
    },
    {
      population: 'a signed-out visitor with the AI preview on',
      data: () => signedOutWithAiPreview,
      aiOn: false,
    },
    {
      population: 'a pass holder with no account',
      data: () => payingWithoutAccount,
      aiOn: false,
    },
    {
      population: 'a pass holder with no account and AI on',
      data: () => payingWithoutAccount,
      aiOn: true,
    },
  ])(
    'shows the server copy after a failed unlock for $population',
    async ({ data, aiOn }) => {
      setUserLocals(data());
      stubUnlockAnswer(
        { code: 'unknown', message: 'Claude declined this file.' },
        400
      );
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={aiOn} />
      );
      await submitFiles(container, ['locked.pdf']);
      await unlockWithPassword();

      expect(
        await screen.findByText('Claude declined this file.')
      ).toBeInTheDocument();
      expect(screen.queryByLabelText('PDF password')).toBeNull();
    }
  );

  it.each([
    {
      population: 'a pass holder with no account',
      data: () => payingWithoutAccount,
    },
    {
      population: 'a Pro subscriber who turned AI on at the prompt',
      data: () => paidAccount({ planSource: 'stripe' }),
    },
  ])(
    'sends the stored AI choice with the retry of $population',
    async ({ data }) => {
      setUserLocals(data());
      globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
      stubUnlockAnswer(
        { code: 'unknown', message: 'Claude declined this file.' },
        400
      );
      const fetchMock = vi.mocked(globalThis.fetch) as unknown as Mock;
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn />
      );
      await submitFiles(container, ['locked.pdf']);
      await unlockWithPassword();

      expect(
        await screen.findByText('Claude declined this file.')
      ).toBeInTheDocument();
      const [, init] = callsTo(
        fetchMock,
        '/api/upload/retry-with-credential'
      )[0];
      expect(
        ((init as RequestInit).body as FormData).get('claude-ai-flashcards')
      ).toBe('true');
    }
  );

  it('keeps the unlock step, says why and counts no attempt when rate limited', async () => {
    stubUnlockAnswer({ message: 'Too many password attempts.' }, 429);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['locked.pdf']);
    await unlockWithPassword();
    await screen.findByText('Too many password attempts.');
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await settle();

    expect(screen.getByLabelText('PDF password')).toBeInTheDocument();
    expect(screen.queryByText(/^Still stuck\?/)).toBeNull();
  });

  it.each([
    [
      'the server refuses the password itself',
      { error: 'needs_password', message: 'Invalid credential.' },
    ],
    [
      'the password was wrong',
      { error: 'needs_password', reason: 'wrong_password' },
    ],
  ])('keeps the unlock step when %s', async (_case, body) => {
    stubUnlockAnswer(body, 400);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['locked.pdf']);
    await unlockWithPassword();

    expect(
      await screen.findByText(
        "That didn't open the file. Check for typos and try again."
      )
    ).toBeInTheDocument();
    expect(screen.getByLabelText('PDF password')).toBeInTheDocument();
  });

  it('follows the server to the limit page when an unlocked PDF is over the card limit', async () => {
    const locationStub = { href: '', origin: 'http://localhost' } as Location;
    vi.stubGlobal('location', locationStub);
    const fetchMock = vi.fn((url: string) => {
      if (url === '/api/ai/credits') {
        return Promise.resolve(creditsResponse(1347));
      }
      if (url === '/api/upload/file') {
        return Promise.resolve(needsPassword);
      }
      if (url === '/api/upload/retry-with-credential') {
        return Promise.resolve({
          redirected: true,
          url: 'http://localhost/limit?kind=card_count',
          status: 200,
          headers: new Headers({}),
        });
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['locked.pdf']);
    await unlockWithPassword();

    await waitFor(() => {
      expect(locationStub.href).toBe('http://localhost/limit?kind=card_count');
    });
  });

  it.each([
    { population: 'a pass holder', data: passHolder },
    { population: 'a signed-in free account', data: freeSignedIn },
    { population: 'a signed-out visitor', data: signedOut },
  ])(
    'leaves a thin deck from a PDF unlocked with its password to the notice for $population',
    async ({ data }) => {
      setUserLocals(data);
      stubLockedPdfServer(2);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      await submitFiles(container, ['locked.pdf']);
      await unlockWithPassword();

      expect(
        await screen.findByText(/^Only 2 cards came from this file\./)
      ).toBeInTheDocument();
    }
  );

  it.each([
    ['a pass holder', passHolder],
    ['a signed-in free account', freeSignedIn],
    ['a signed-out visitor', signedOut],
  ])(
    'gives a thin PDF deck the ready screen with the thin-deck notice and no Claude preview offer for %s',
    async (_population, data) => {
      setUserLocals(data);
      stubServer([deckResponse(2)]);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      await submitFiles(container, ['notes.pdf']);

      expect(
        await screen.findByText('Your deck is ready: 2 cards.')
      ).toBeInTheDocument();
      expect(
        await screen.findByText(/^Only 2 cards came from this file\./)
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Make another deck' })
      ).toBeInTheDocument();
      await settle();
      expect(
        screen.queryByRole('region', {
          name: 'Preview what Claude would write from this file',
        })
      ).toBeNull();
      expect(
        screen.queryByRole('button', {
          name: 'Preview cards Claude would write',
        })
      ).toBeNull();
    }
  );

  it.each([
    ['a pass holder', passHolder],
    ['a signed-in free account', freeSignedIn],
    ['a signed-out visitor', signedOut],
  ])(
    'gives a thick PDF deck the ready screen with no thin-deck notice for %s',
    async (_population, data) => {
      setUserLocals(data);
      stubServer([deckResponse(40)]);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      await submitFiles(container, ['notes.pdf']);

      expect(
        await screen.findByText('Your deck is ready: 40 cards.')
      ).toBeInTheDocument();
      await settle();
      expect(screen.queryByText(/came from this file/)).toBeNull();
      expect(
        screen.queryByRole('button', {
          name: 'Preview cards Claude would write',
        })
      ).toBeNull();
    }
  );

  it.each([
    ['thin Markdown deck', new File(['x'], 'notes.md'), 2],
    ['thin HTML deck', new File(['x'], 'notes.html'), 2],
    ['thin CSV deck', new File(['x'], 'notes.csv'), 2],
    [
      'long PDF with few cards',
      new File([new Uint8Array(200 * 1024)], 'notes.pdf'),
      5,
    ],
    [
      'long text file with few cards',
      new File([new Uint8Array(20 * 1024)], 'notes.txt'),
      5,
    ],
    [
      'long Markdown file with few cards',
      new File([new Uint8Array(20 * 1024)], 'notes.md'),
      5,
    ],
  ])(
    'gives a %s the ready screen with no thin-deck notice and no Claude preview offer, even with the old offer flag in the locals',
    async (_population, file, cards) => {
      setUserLocals({
        ...freeSignedIn,
        features: { thinDeckAiOffer: true },
      } as unknown as ReturnType<typeof useUserLocals>['data']);
      stubServer([deckResponse(cards)]);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      await submitFiles(container, [file]);

      expect(
        await screen.findByText(`Your deck is ready: ${cards} cards.`)
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Download deck' })
      ).toBeInTheDocument();
      await settle();
      expect(screen.queryByText(/came from this file/)).toBeNull();
      expect(
        screen.queryByRole('region', {
          name: 'Preview what Claude would write from this file',
        })
      ).toBeNull();
      expect(
        screen.queryByRole('button', {
          name: 'Preview cards Claude would write',
        })
      ).toBeNull();
    }
  );

  it('keeps Claude on when Try again resends a Claude resend whose request never arrived', async () => {
    stubLeavingPage();
    const fetchMock = stubServer([pdfQuestion, networkDrop, asyncJobAccepted]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    fireEvent.click(await tapPdfQuestionAi(container));
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(3)
    );
    const retried = callsTo(fetchMock, '/api/upload/file')[2][1]
      .body as FormData;
    expect(retried.getAll('claude-ai-flashcards')).toEqual(['true']);
    expect(retried.getAll('pdf-page-pairs')).toEqual(['false']);
  });

  const switchedToOpenAi = {
    ...passHolder,
    aiProviders: { offered: ['anthropic', 'openai'], chosen: 'openai' },
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  it('sends Try again without AI when the person changed the AI company after the failed attempt', async () => {
    localStorage.setItem('claude-ai-flashcards', 'false');
    stubLeavingPage();
    const fetchMock = stubServer([pdfQuestion, networkDrop, asyncJobAccepted]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    fireEvent.click(await tapPdfQuestionAi(container));
    const retry = await screen.findByRole('button', { name: 'Try again' });

    setUserLocals(switchedToOpenAi);
    rerenderWithAi(false);
    fireEvent.click(retry);

    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(3)
    );
    const retried = callsTo(fetchMock, '/api/upload/file')[2][1]
      .body as FormData;
    expect(retried.getAll('claude-ai-flashcards')).toEqual(['false']);
  });

  it('answers the PDF question without AI when the person changed the AI company since the upload', async () => {
    localStorage.setItem('claude-ai-flashcards', 'true');
    const fetchMock = stubServer([pdfQuestion, deckResponse(14)]);
    const { container, rerenderWithAi } = renderFormKeepingCache(true);
    await submitFiles(container, ['scan.pdf']);
    const answer = await screen.findByRole('button', {
      name: 'One card per page',
    });

    localStorage.setItem('claude-ai-flashcards', 'false');
    setUserLocals(switchedToOpenAi);
    rerenderWithAi(false);
    fireEvent.click(answer);

    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2)
    );
    const [first, second] = callsTo(fetchMock, '/api/upload/file').map(
      ([, init]) => init.body as FormData
    );
    expect(first.getAll('claude-ai-flashcards')).toEqual(['true']);
    expect(second.getAll('claude-ai-flashcards')).toEqual(['false']);
  });

  it.each([
    { saved: undefined, flag: 'false' },
    { saved: 'anthropic', flag: 'false' },
    { saved: 'openai', flag: 'true' },
  ])(
    'continues an upload saved under $saved with AI $flag for a person now on OpenAI',
    async ({ saved, flag }) => {
      localStorage.setItem('claude-ai-flashcards', 'false');
      stubLeavingPage();
      setUserLocals(switchedToOpenAi);
      await saveInterruptedUpload({
        aiFlag: 'true',
        claudeResend: true,
        aiProvider: saved,
      });
      const fetchMock = stubServer([asyncJobAccepted]);
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
      await waitFor(() =>
        expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1)
      );
      const resumed = callsTo(fetchMock, '/api/upload/file')[0][1]
        .body as FormData;
      expect(resumed.getAll('claude-ai-flashcards')).toEqual([flag]);
    }
  );

  describe('when the AI company changes', () => {
    const offering = (chosen: string | null) =>
      ({
        ...passHolder,
        aiProviders: { offered: ['anthropic', 'openai'], chosen },
      }) as unknown as ReturnType<typeof useUserLocals>['data'];

    const aiFlagsSent = (fetchMock: Mock, url = '/api/upload/file') =>
      callsTo(fetchMock, url).map(([, init]) =>
        (init.body as FormData).getAll('claude-ai-flashcards')
      );

    const companiesSent = (fetchMock: Mock, url = '/api/upload/file') =>
      callsTo(fetchMock, url).map(([, init]) =>
        (init.body as FormData).getAll('ai-provider')
      );

    function switchToOpenAiOnAnotherDevice() {
      readLocalsAgain.mockImplementation(async () => {
        noteSessionAiProvider('openai');
        setUserLocals(switchedToOpenAi);
        return answered(switchedToOpenAi);
      });
    }

    async function switchAwayAndBack() {
      await act(async () => {
        turnOffUploadAi();
        turnOffUploadAi();
      });
    }

    beforeEach(() => {
      resetSessionAiProviderForTests();
      noteSessionAiProvider('anthropic');
      localStorage.setItem('claude-ai-flashcards', 'true');
      setUserLocals(offering(null));
    });

    afterEach(() => {
      resetSessionAiProviderForTests();
    });

    it('answers the PDF question without AI when reading the account again names another company', async () => {
      const fetchMock = stubServer([pdfQuestion, deckResponse(14)]);
      const { container } = renderFormKeepingCache(true);
      await submitFiles(container, ['scan.pdf']);
      const answer = await screen.findByRole('button', {
        name: 'One card per page',
      });
      switchToOpenAiOnAnotherDevice();
      fireEvent.click(answer);

      await waitFor(() =>
        expect(aiFlagsSent(fetchMock)).toEqual([['true'], ['false']])
      );
      expect(companiesSent(fetchMock)).toEqual([['anthropic'], ['anthropic']]);
    });

    it('keeps the attempt under the company on the page, with the AI the account allows', async () => {
      stubLeavingPage();
      stubServer([pdfQuestion, networkDrop]);
      const { container } = renderFormKeepingCache(true);
      await submitFiles(container, ['scan.pdf']);
      const answer = await screen.findByRole('button', {
        name: 'One card per page',
      });
      const save = vi.spyOn(getPendingUploadStore(), 'save');
      switchToOpenAiOnAnotherDevice();
      fireEvent.click(answer);

      await waitFor(() =>
        expect(save).toHaveBeenLastCalledWith(
          expect.objectContaining({ aiProvider: 'anthropic', aiFlag: 'false' })
        )
      );
      save.mockRestore();
    });

    it('sends Try again without AI when reading the account again names another company', async () => {
      localStorage.setItem('claude-ai-flashcards', 'false');
      stubLeavingPage();
      const fetchMock = stubServer([
        pdfQuestion,
        networkDrop,
        asyncJobAccepted,
      ]);
      const { container } = renderFormKeepingCache(false);
      fireEvent.click(await tapPdfQuestionAi(container));
      const retry = await screen.findByRole('button', { name: 'Try again' });
      switchToOpenAiOnAnotherDevice();
      fireEvent.click(retry);

      await waitFor(() =>
        expect(aiFlagsSent(fetchMock)).toEqual([['false'], ['true'], ['false']])
      );
      expect(companiesSent(fetchMock)).toEqual([
        ['anthropic'],
        ['anthropic'],
        ['anthropic'],
      ]);
    });

    it('holds an AI pick for a company the page did not show, names it, and sends on the next tap', async () => {
      stubLeavingPage();
      localStorage.setItem('claude-ai-flashcards', 'false');
      const fetchMock = stubServer([pdfQuestion, asyncJobAccepted]);
      const { container, rerenderWithAi } = renderFormKeepingCache(false);
      const pick = await tapPdfQuestionAi(container);
      switchToOpenAiOnAnotherDevice();
      fireEvent.click(pick);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Nothing was sent because your AI provider changed. Try again to send this file to OpenAI.'
      );
      expect(aiFlagsSent(fetchMock)).toEqual([['false']]);

      rerenderWithAi(false);
      fireEvent.click(
        screen.getByRole('button', { name: 'Make cards with AI' })
      );
      await waitFor(() =>
        expect(aiFlagsSent(fetchMock)).toEqual([['false'], ['true']])
      );
      expect(companiesSent(fetchMock)).toEqual([['anthropic'], ['openai']]);
    });

    const holdAiPickForOpenAi = async () => {
      stubLeavingPage();
      localStorage.setItem('claude-ai-flashcards', 'false');
      const fetchMock = stubServer([pdfQuestion, asyncJobAccepted]);
      const form = renderFormKeepingCache(false);
      const pick = await tapPdfQuestionAi(form.container);
      return { ...form, fetchMock, pick };
    };

    it('names the company the next tap sends to when the person switches back after a hold', async () => {
      const { fetchMock, pick, rerenderWithAi } = await holdAiPickForOpenAi();
      switchToOpenAiOnAnotherDevice();
      fireEvent.click(pick);
      await screen.findByRole('alert');

      noteSessionAiProvider('anthropic');
      setUserLocals(offering('anthropic'));
      rerenderWithAi(false);
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Nothing was sent because your AI provider changed. Try again to send this file to Anthropic.'
      );

      fireEvent.click(
        screen.getByRole('button', { name: 'Make cards with AI' })
      );
      await waitFor(() =>
        expect(companiesSent(fetchMock)).toEqual([['anthropic'], ['anthropic']])
      );
      expect(aiFlagsSent(fetchMock)).toEqual([['false'], ['true']]);
    });

    it('holds an AI pick without naming a company when the account comes back without its providers', async () => {
      setUserLocals(offering('openai'));
      const { fetchMock, pick } = await holdAiPickForOpenAi();
      readLocalsAgain.mockResolvedValue(
        answered({ ...passHolder, aiProviders: null } as typeof passHolder)
      );
      fireEvent.click(pick);

      expect(await screen.findByRole('alert')).toHaveTextContent(UNCONFIRMED);
      expect(aiFlagsSent(fetchMock)).toEqual([['false']]);
    });

    describe('with no account data and the setting saved for OpenAI', () => {
      beforeEach(() => {
        resetSessionAiProviderForTests();
        localStorage.setItem('claude-ai-flashcards-provider', 'openai');
        setUserLocals(undefined);
      });

      it('sends a submit with a pass token without AI', async () => {
        storePassToken('cs_old_pass');
        const fetchMock = stubServer([deckResponse(3)]);
        const { container } = renderFormKeepingCache(true);
        await submitFiles(container, ['lecture.pdf']);

        await waitFor(() =>
          expect(aiFlagsSent(fetchMock)).toEqual([['false']])
        );
        expect(companiesSent(fetchMock)).toEqual([['anthropic']]);
      });

      it('sends a PDF unlock without AI', async () => {
        const unlock = '/api/upload/retry-with-credential';
        const fetchMock = stubServer([
          jsonAnswer(
            400,
            { error: 'needs_password', reason: 'missing_password' },
            sentBy('7')
          ),
          deckResponse(3),
        ]);
        const { container } = renderFormKeepingCache(true);
        await submitFiles(container, ['locked.pdf']);
        await unlockWithPassword();

        await waitFor(() =>
          expect(aiFlagsSent(fetchMock, unlock)).toEqual([['false']])
        );
        expect(companiesSent(fetchMock, unlock)).toEqual([['anthropic']]);
      });
    });

    it.each([
      {
        state: 'empty deck',
        answer: () => deckResponse(0),
        panel: 'empty-deck-chat-panel',
      },
      {
        state: 'error',
        answer: () => jsonAnswer(400, { message: 'Bad request' }),
        panel: 'error-state-chat-panel',
      },
    ])(
      'stops saying AI is off in the $state chat once AI is turned on on the page',
      async ({ answer, panel }) => {
        mockGet2ankiApi.mockReturnValue({
          ...mockGet2ankiApi(),
          setAiProvider: async () => {
            setUserLocals(offering('openai'));
            return 'saved' as const;
          },
        } as unknown as ReturnType<typeof get2ankiApi>);
        stubServer([answer()]);
        const { container, rerenderWithAi } = renderFormKeepingCache(true);
        await submitFiles(container, ['lecture.pdf']);
        const toggle = await waitFor(() => {
          const found = container.querySelector<HTMLButtonElement>(
            `button[aria-controls="${panel}"]`
          );
          if (found == null) throw new Error('no chat toggle yet');
          return found;
        });
        fireEvent.click(toggle);
        const chat = within(
          container.querySelector<HTMLElement>(`#${panel}`) ?? container
        );
        fireEvent.click(
          await chat.findByRole('button', { name: /Anthropic.*Change/ })
        );
        fireEvent.click(chat.getByRole('radio', { name: 'OpenAI' }));
        await waitFor(() =>
          expect(localStorage.getItem('claude-ai-flashcards')).toBe('false')
        );
        rerenderWithAi(false);
        await chat.findByText(/^AI is off for uploads/);

        rerenderWithAi(true);
        expect(chat.getByText(/^Saved\. OpenAI writes/)).toBeInTheDocument();
        expect(chat.queryByText(/^AI is off for uploads/)).toBeNull();
      }
    );

    it('answers the PDF question without AI after a switch away and back', async () => {
      const fetchMock = stubServer([pdfQuestion, deckResponse(14)]);
      const { container, rerenderWithAi } = renderFormKeepingCache(true);
      await submitFiles(container, ['scan.pdf']);
      const answer = await screen.findByRole('button', {
        name: 'One card per page',
      });
      await switchAwayAndBack();
      rerenderWithAi(false);
      fireEvent.click(answer);

      await waitFor(() =>
        expect(aiFlagsSent(fetchMock)).toEqual([['true'], ['false']])
      );
    });

    it('sends Try again without AI after a switch away and back', async () => {
      stubLeavingPage();
      const fetchMock = stubServer([
        pdfQuestion,
        networkDrop,
        asyncJobAccepted,
      ]);
      const { container, rerenderWithAi } = renderFormKeepingCache(true);
      fireEvent.click(await tapPdfQuestionAi(container));
      await screen.findByRole('button', { name: 'Try again' });
      await switchAwayAndBack();
      rerenderWithAi(false);
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

      await waitFor(() =>
        expect(aiFlagsSent(fetchMock)).toEqual([['true'], ['true'], ['false']])
      );
    });

    it.each([
      { chosen: null, company: 'anthropic' },
      { chosen: 'openai', company: 'openai' },
    ])(
      'names $company on a first upload when the account chose $chosen',
      async ({ chosen, company }) => {
        setUserLocals(offering(chosen));
        const fetchMock = stubServer([deckResponse(3)]);
        const { container } = renderFormKeepingCache(true);
        await submitFiles(container, ['lecture.pdf']);
        await waitFor(() =>
          expect(companiesSent(fetchMock)).toEqual([[company]])
        );
      }
    );

    it.each([
      { saved: 'anthropic', company: 'anthropic' },
      { saved: undefined, company: 'anthropic' },
      { saved: 'openai', company: 'openai' },
    ])(
      'names $company when it continues an upload saved under $saved by a person now on OpenAI',
      async ({ saved, company }) => {
        stubLeavingPage();
        setUserLocals(switchedToOpenAi);
        await saveInterruptedUpload({ aiFlag: 'true', aiProvider: saved });
        const fetchMock = stubServer([asyncJobAccepted]);
        renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);
        fireEvent.click(
          await screen.findByRole('button', { name: 'Continue' })
        );
        await waitFor(() =>
          expect(companiesSent(fetchMock)).toEqual([[company]])
        );
      }
    );

    it('names the company on the page when a password unlocks a PDF', async () => {
      setUserLocals(offering('openai'));
      const fetchMock = stubLockedPdfServer(40);
      const { container } = renderFormKeepingCache(true);
      await submitFiles(container, ['locked.pdf']);
      await unlockWithPassword();
      await screen.findByRole('button', { name: 'Make another deck' });
      expect(
        companiesSent(fetchMock, '/api/upload/retry-with-credential')
      ).toEqual([['openai']]);
    });

    it('continues without AI an upload saved before a switch away and back', async () => {
      stubLeavingPage();
      await saveInterruptedUpload({
        aiFlag: 'true',
        claudeResend: true,
        aiProvider: 'anthropic',
      });
      await switchAwayAndBack();
      const fetchMock = stubServer([asyncJobAccepted]);
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));

      await waitFor(() => expect(aiFlagsSent(fetchMock)).toEqual([['false']]));
    });

    it('continues with AI an upload saved after the last switch', async () => {
      stubLeavingPage();
      markAiSwitch();
      await saveInterruptedUpload({
        aiFlag: 'true',
        claudeResend: true,
        aiProvider: 'anthropic',
        aiSwitchMarker: localStorage.getItem('ai-provider-switch') ?? undefined,
      });
      const fetchMock = stubServer([asyncJobAccepted]);
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));

      await waitFor(() => expect(aiFlagsSent(fetchMock)).toEqual([['true']]));
    });

    const providerChanged = jsonAnswer(409, {
      code: 'ai_provider_changed',
      message: 'You changed AI provider, so this file was not converted.',
    });

    const pickFromDropbox = (container: HTMLElement) => {
      vi.stubEnv('REACT_APP_DROPBOX_APP_KEY', 'test-key');
      vi.stubGlobal('Dropbox', {
        choose: ({ success }: { success: (files: unknown[]) => void }) =>
          success([
            {
              id: 'id:3',
              name: 'notes.pdf',
              bytes: 100,
              icon: 'page',
              isDir: false,
              link: 'https://dl.dropboxusercontent.com/x/notes.pdf',
              linkType: 'direct',
            },
          ]),
      });
      fireEvent.click(
        container.querySelector(
          'button[aria-label="Choose from Dropbox"]'
        ) as HTMLButtonElement
      );
    };

    it.each([
      {
        how: 'a dropped file',
        send: (container: HTMLElement) =>
          submitFiles(container, ['lecture.pdf']),
      },
      { how: 'a Dropbox file', send: pickFromDropbox },
    ])(
      'reads the account again when the server refuses $how because the company changed',
      async ({ send }) => {
        const fetchMock = stubServer([providerChanged, deckResponse(3)]);
        const { container, rerenderWithAi } = renderFormKeepingCache(true);
        switchToOpenAiOnAnotherDevice();
        const readAgain = readLocalsAgain;
        await send(container);
        await waitFor(() => expect(readAgain).toHaveBeenCalledTimes(1));
        expect(localStorage.getItem('claude-ai-flashcards')).toBe('false');

        rerenderWithAi(false);
        await submitFiles(container, ['lecture.pdf']);
        await waitFor(() =>
          expect(aiFlagsSent(fetchMock).at(-1)).toEqual(['false'])
        );
        expect(companiesSent(fetchMock).at(-1)).toEqual(['openai']);
      }
    );

    it('reads the account again when a PDF unlock is refused because the company changed', async () => {
      const lockedServer = stubLockedPdfServer(40);
      const fetchMock = vi.fn((url: string) =>
        url === '/api/upload/retry-with-credential'
          ? Promise.resolve(providerChanged)
          : lockedServer(url)
      );
      vi.stubGlobal('fetch', fetchMock);
      const { container } = renderFormKeepingCache(true);
      await submitFiles(container, ['locked.pdf']);
      await screen.findByLabelText('PDF password');
      switchToOpenAiOnAnotherDevice();
      const readAgain = readLocalsAgain;
      await unlockWithPassword();
      await waitFor(() => expect(readAgain).toHaveBeenCalledTimes(1));
      expect(localStorage.getItem('claude-ai-flashcards')).toBe('false');
    });

    it('keeps naming the old company, which the server refuses, when reading the account again fails', async () => {
      const fetchMock = stubServer([providerChanged]);
      const { container } = renderFormKeepingCache(true);
      failAccountRead();
      const readAgain = readLocalsAgain;
      await submitFiles(container, ['lecture.pdf']);
      await waitFor(() => expect(readAgain).toHaveBeenCalledTimes(1));
      await submitFiles(container, ['lecture.pdf']);
      await waitFor(() =>
        expect(companiesSent(fetchMock)).toEqual([['anthropic'], ['anthropic']])
      );
    });

    it.each([
      {
        state: 'empty deck',
        answer: () => deckResponse(0),
        panel: 'empty-deck-chat-panel',
      },
      {
        state: 'error',
        answer: () => jsonAnswer(400, { message: 'Bad request' }),
        panel: 'error-state-chat-panel',
      },
    ])(
      'changes the AI company from the $state chat and sends the next upload without AI',
      async ({ answer, panel }) => {
        const setAiProvider = vi.fn(async () => {
          setUserLocals(offering('openai'));
          return 'saved' as const;
        });
        mockGet2ankiApi.mockReturnValue({
          ...mockGet2ankiApi(),
          setAiProvider,
        } as unknown as ReturnType<typeof get2ankiApi>);
        const fetchMock = stubServer([answer(), deckResponse(3)]);
        const { container, rerenderWithAi } = renderFormKeepingCache(true);
        await submitFiles(container, ['lecture.pdf']);
        const toggle = await waitFor(() => {
          const found = container.querySelector(
            `button[aria-controls="${panel}"]`
          );
          expect(found).not.toBeNull();
          return found as HTMLButtonElement;
        });
        fireEvent.click(toggle);
        const chat = within(
          container.querySelector(`#${panel}`) as HTMLElement
        );
        fireEvent.click(
          await chat.findByRole('button', { name: /Anthropic.*Change/ })
        );
        fireEvent.click(chat.getByRole('radio', { name: 'OpenAI' }));
        await waitFor(() =>
          expect(localStorage.getItem('claude-ai-flashcards')).toBe('false')
        );
        expect(setAiProvider).toHaveBeenCalledWith('openai');

        rerenderWithAi(localStorage.getItem('claude-ai-flashcards') === 'true');
        await chat.findByText(/^AI is off for uploads/);
        expect(chat.getByText(/^Saved\. OpenAI writes/)).toBeInTheDocument();
        await submitFiles(container, ['lecture.pdf']);
        await waitFor(() =>
          expect(aiFlagsSent(fetchMock)).toEqual([['true'], ['false']])
        );
        expect(companiesSent(fetchMock)).toEqual([['anthropic'], ['openai']]);
      }
    );

    function holdCompanySave() {
      let finishSave: (result: 'saved') => void = () => undefined;
      mockGet2ankiApi.mockReturnValue({
        ...mockGet2ankiApi(),
        setAiProvider: () =>
          new Promise<'saved'>((resolve) => {
            finishSave = resolve;
          }),
      } as unknown as ReturnType<typeof get2ankiApi>);
      let saving: Promise<unknown> = Promise.resolve();
      act(() => {
        saving = saveAiProvider(
          new QueryClient(),
          { offered: ['anthropic', 'openai'], chosen: null },
          'openai'
        );
      });
      return () =>
        act(async () => {
          finishSave('saved');
          await saving;
        });
    }

    async function expectHeldThenSentWithoutAi(
      fetchMock: Mock,
      url: string,
      finishSave: () => Promise<void>
    ) {
      await settle();
      expect(aiFlagsSent(fetchMock, url)).toEqual([]);
      await finishSave();
      await waitFor(() =>
        expect(aiFlagsSent(fetchMock, url)).toEqual([['false']])
      );
    }

    it('holds a dropped file until the company is saved, then sends it without AI', async () => {
      const fetchMock = stubServer([deckResponse(3)]);
      const { container } = renderFormKeepingCache(true);
      const finishSave = holdCompanySave();
      await submitFiles(container, ['lecture.pdf']);
      await expectHeldThenSentWithoutAi(
        fetchMock,
        '/api/upload/file',
        finishSave
      );
    });

    it('holds a Dropbox file until the company is saved, then sends it without AI', async () => {
      vi.stubEnv('REACT_APP_DROPBOX_APP_KEY', 'test-key');
      vi.stubGlobal('Dropbox', {
        choose: ({ success }: { success: (files: unknown[]) => void }) =>
          success([
            {
              id: 'id:2',
              name: 'notes.pdf',
              bytes: 100,
              icon: 'page',
              isDir: false,
              link: 'https://dl.dropboxusercontent.com/x/notes.pdf',
              linkType: 'direct',
            },
          ]),
      });
      const fetchMock = stubServer([deckResponse(3)]);
      const { container } = renderFormKeepingCache(true);
      const finishSave = holdCompanySave();
      fireEvent.click(
        container.querySelector(
          'button[aria-label="Choose from Dropbox"]'
        ) as HTMLButtonElement
      );
      await expectHeldThenSentWithoutAi(
        fetchMock,
        '/api/upload/dropbox',
        finishSave
      );
    });

    it('holds a Google Drive file until the company is saved, then sends it without AI', async () => {
      vi.stubEnv('REACT_APP_GOOGLE_CLIENT_ID', 'test-client');
      vi.stubEnv('REACT_APP_GOOGLE_API_KEY', 'AIza' + 'fake-test-key');
      vi.stubGlobal('scrollTo', vi.fn());
      stubGoogleDrivePicked();
      const fetchMock = stubServer([deckResponse(3)]);
      const { container } = renderFormKeepingCache(true);
      const finishSave = holdCompanySave();
      fireEvent.click(
        within(container).getByRole('button', { name: 'Google Drive' })
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Choose from Google Drive' })
      );
      await expectHeldThenSentWithoutAi(
        fetchMock,
        '/api/upload/google_drive',
        finishSave
      );
    });

    it('holds a PDF unlock until the company is saved, then sends it without AI', async () => {
      const fetchMock = stubLockedPdfServer(40);
      const { container } = renderFormKeepingCache(true);
      await submitFiles(container, ['locked.pdf']);
      await screen.findByLabelText('PDF password');
      const finishSave = holdCompanySave();
      await unlockWithPassword();
      await expectHeldThenSentWithoutAi(
        fetchMock,
        '/api/upload/retry-with-credential',
        finishSave
      );
    });

    it('holds a continued upload until the company is saved, then sends it without AI', async () => {
      stubLeavingPage();
      await saveInterruptedUpload({
        aiFlag: 'true',
        claudeResend: true,
        aiProvider: 'anthropic',
      });
      const fetchMock = stubServer([asyncJobAccepted]);
      renderFormKeepingCache(false);
      const resume = await screen.findByRole('button', { name: 'Continue' });
      const finishSave = holdCompanySave();
      fireEvent.click(resume);
      await expectHeldThenSentWithoutAi(
        fetchMock,
        '/api/upload/file',
        finishSave
      );
    });
  });

  it('reports converting while an upload is pending and not after', async () => {
    let answer: (response: unknown) => void = () => undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url === '/api/upload/file'
          ? new Promise((resolve) => {
              answer = resolve;
            })
          : Promise.resolve(new Response(null, { status: 204 }))
      )
    );
    const onConvertingChange = vi.fn();
    const { container } = renderUploadForm(
      <UploadForm
        setErrorMessage={vi.fn()}
        aiOn={false}
        onConvertingChange={onConvertingChange}
      />
    );
    expect(onConvertingChange).toHaveBeenLastCalledWith(false);
    await submitFiles(container, ['lecture.pdf']);
    await waitFor(() =>
      expect(onConvertingChange).toHaveBeenLastCalledWith(true)
    );

    await act(async () => answer(deckResponse(3)));
    await waitFor(() =>
      expect(onConvertingChange).toHaveBeenLastCalledWith(false)
    );
  });

  it('puts a line saying why in place of the deck after another account answers the PDF question on this page', async () => {
    const fetchMock = stubServer([
      pdfQuestion,
      deckResponse(14, { 'X-Pdf-Fallback': 'single' }),
    ]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    await submitFiles(container, ['scan.pdf']);
    const answer = await screen.findByRole('button', {
      name: 'One card per page',
    });

    signInElsewhere();
    fireEvent.click(answer);
    await settle();
    rerenderWithAi(false);

    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
    expect(
      screen.getByText(OTHER_ACCOUNT_LINE, { selector: 'p' })
    ).toBeInTheDocument();
  });

  it('sends Try again under the account the page shows when reading it again hangs', async () => {
    const fetchMock = stubServer([networkDrop, deckResponse(7)]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['lecture.pdf']);
    const retry = await screen.findByRole('button', { name: 'Try again' });

    readLocalsAgain.mockReturnValue(new Promise(() => {}));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(retry);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
    } finally {
      vi.useRealTimers();
    }

    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2)
    );
  });

  it('sends one Claude resend and records one tap for a double click while the account is read again', async () => {
    stubLeavingPage();
    const fetchMock = stubServer([pdfQuestion, asyncJobAccepted]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    const claude = await tapPdfQuestionAi(container);

    fireEvent.click(claude);
    fireEvent.click(claude);
    await settle();

    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2);
    expect(eventsNamed('upload_ai_rescue_clicked')).toEqual([
      ['upload_ai_rescue_clicked', { state: 'paying' }],
    ]);
  });

  it("sends nothing from the empty state's Make cards with AI under another account, and drops the button once the page shows it", async () => {
    const fetchMock = stubServer([jsonAnswer(400, emptyExport)]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    await submitFiles(container, ['notes.html']);
    const claude = await screen.findByRole('button', {
      name: 'Make cards with AI',
    });

    signInElsewhere();
    fireEvent.click(claude);
    await settle();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
    expect(eventsNamed('upload_ai_rescue_clicked')).toEqual([]);

    rerenderWithAi(false);
    expect(
      screen.queryByRole('button', { name: 'Make cards with AI' })
    ).toBeNull();
    expect(
      screen.getByText(OTHER_ACCOUNT_LINE, { selector: 'p' })
    ).toBeInTheDocument();
  });

  it("sends the PDF back with AI on from the PDF question's Make cards with AI", async () => {
    stubLeavingPage();
    const fetchMock = stubServer([pdfQuestion, asyncJobAccepted]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['scan.pdf']);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Make cards with AI' })
    );

    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2)
    );
    const resent = callsTo(fetchMock, '/api/upload/file')[1][1]
      .body as FormData;
    expect(resent.getAll('claude-ai-flashcards')).toEqual(['true']);
    expect((resent.get('pakker') as File).name).toBe('scan.pdf');
  });

  it("sends nothing from the PDF question's Make cards with AI under another account, and drops the button once the page shows it", async () => {
    const fetchMock = stubServer([pdfQuestion]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    await submitFiles(container, ['scan.pdf']);
    const claude = await screen.findByRole('button', {
      name: 'Make cards with AI',
    });

    signInElsewhere();
    fireEvent.click(claude);
    await settle();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);

    rerenderWithAi(false);
    expect(
      screen.queryByRole('button', { name: 'Make cards with AI' })
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'One card per page' })
    ).toBeNull();
    expect(
      screen.getByText(OTHER_ACCOUNT_LINE, { selector: 'p' })
    ).toBeInTheDocument();
  });

  it('sends a Claude resend with AI even while this browser makes two pages one card', async () => {
    globalThis.localStorage.setItem('pdf-page-pairs', 'true');
    stubLeavingPage();
    const fetchMock = stubServer([pdfQuestion, asyncJobAccepted]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    fireEvent.click(await tapPdfQuestionAi(container));

    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2)
    );
    const resent = callsTo(fetchMock, '/api/upload/file')[1][1]
      .body as FormData;
    expect(resent.getAll('claude-ai-flashcards')).toEqual(['true']);
    expect(resent.getAll('pdf-page-pairs')).toEqual(['false']);
  });

  it('sends nothing and records no choice when another account picks a structure for the kept file', async () => {
    const fetchMock = stubServer([
      jsonAnswer(400, {
        ...emptyExport,
        rescue: [{ rule: 'heading', cards: 2 }],
      }),
    ]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['notes.html']);
    const pick = await screen.findByRole('button', {
      name: 'Make 2 cards from the headings',
    });

    signInElsewhere();
    fireEvent.click(pick);
    await settle();

    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
    expect(eventsNamed('upload_rescue_chosen')).toEqual([]);
  });

  it('sends nothing, records no answer and remembers nothing when another account answers the PDF question for the kept file', async () => {
    const fetchMock = stubServer([pdfQuestion]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['scan.pdf']);
    const answer = await screen.findByRole('button', {
      name: 'One card per page',
    });
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'Remember my choice on this device',
      })
    );

    signInElsewhere();
    fireEvent.click(answer);
    await settle();

    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
    expect(eventsNamed('pdf_fallback_chosen')).toEqual([]);
    expect(globalThis.localStorage.getItem('pdf-fallback')).toBeNull();
  });

  it("sends a visitor's file again without AI from the preview's Continue without AI", async () => {
    setUserLocals(signedOutWithAiPreview);
    const fetchMock = stubServer([
      jsonAnswer(200, {
        kind: 'ai_preview',
        cards: [{ front: 'What does the Krebs cycle make?', back: 'ATP' }],
      }),
      deckResponse(12),
    ]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn />
    );
    await submitFiles(container, ['lecture.pdf']);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Continue without AI' })
    );

    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2)
    );
    const resent = callsTo(fetchMock, '/api/upload/file')[1][1]
      .body as FormData;
    expect(resent.getAll('claude-ai-flashcards')).toEqual(['false']);
    expect((resent.get('pakker') as File).name).toBe('lecture.pdf');
  });

  it("offers the free nested-toggle fix on the deck a visitor's Continue without AI built", async () => {
    setUserLocals(signedOutWithAiPreview);
    const fetchMock = stubServer([
      jsonAnswer(200, {
        kind: 'ai_preview',
        cards: [{ front: 'What is shaddah?', back: 'Doubling' }],
      }),
      deckResponse(2, { 'X-Folded-Toggle-Count': '3' }),
      deckResponse(5),
    ]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn />
    );
    await submitFiles(container, ['sections.html']);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Continue without AI' })
    );
    try {
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Make cards from the inner toggles too',
        })
      );

      await waitFor(() =>
        expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(3)
      );
      const resent = callsTo(fetchMock, '/api/upload/file')[2][1]
        .body as FormData;
      expect(resent.get('promote-nested-toggles')).toBe('true');
      expect(resent.getAll('claude-ai-flashcards')).toEqual(['false']);
    } finally {
      globalThis.localStorage.removeItem('promote-nested-toggles');
    }
  });

  it('offers the free nested-toggle fix when a visitor with AI on gets a parser deck without a preview', async () => {
    setUserLocals(signedOut);
    const fetchMock = stubServer([
      deckResponse(2, { 'X-Folded-Toggle-Count': '3' }),
      deckResponse(5),
    ]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn />
    );
    await submitFiles(container, ['sections.html']);
    try {
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Make cards from the inner toggles too',
        })
      );

      await waitFor(() =>
        expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2)
      );
      const resent = callsTo(fetchMock, '/api/upload/file')[1][1]
        .body as FormData;
      expect(resent.get('promote-nested-toggles')).toBe('true');
      expect(resent.getAll('claude-ai-flashcards')).toEqual(['false']);
    } finally {
      globalThis.localStorage.removeItem('promote-nested-toggles');
    }
  });

  it("sends nothing when another account continues without AI from a visitor's preview", async () => {
    setUserLocals(signedOutWithAiPreview);
    const fetchMock = stubServer([
      jsonAnswer(200, {
        kind: 'ai_preview',
        cards: [{ front: 'What does the Krebs cycle make?', back: 'ATP' }],
      }),
    ]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn />
    );
    await submitFiles(container, ['lecture.pdf']);
    const withoutAi = await screen.findByRole('button', {
      name: 'Continue without AI',
    });

    signInElsewhere();
    fireEvent.click(withoutAi);
    await settle();

    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
  });

  it('sends nothing when another account taps Try again for the kept file', async () => {
    const fetchMock = stubServer([networkDrop]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['lecture.pdf']);
    const retry = await screen.findByRole('button', { name: 'Try again' });

    signInElsewhere();
    fireEvent.click(retry);
    await settle();

    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
  });

  it('applies the AI choice on screen when Try again follows a dropped Continue without AI', async () => {
    setUserLocals(signedOutWithAiPreview);
    const fetchMock = stubServer([
      jsonAnswer(200, {
        kind: 'ai_preview',
        cards: [{ front: 'What does the Krebs cycle make?', back: 'ATP' }],
      }),
      networkDrop,
      deckResponse(12),
    ]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn />
    );
    await submitFiles(container, ['lecture.pdf']);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Continue without AI' })
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(3)
    );
    const retried = callsTo(fetchMock, '/api/upload/file')[2][1]
      .body as FormData;
    expect(retried.getAll('claude-ai-flashcards')).toEqual(['true']);
  });

  it('sends Claude on when Try again follows turning Claude on after a dropped upload', async () => {
    stubLeavingPage();
    const fetchMock = stubServer([networkDrop, asyncJobAccepted]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    await submitFiles(container, ['lecture.pdf']);
    await screen.findByRole('button', { name: 'Try again' });

    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    rerenderWithAi(true);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2)
    );
    const retried = callsTo(fetchMock, '/api/upload/file')[1][1]
      .body as FormData;
    expect(retried.getAll('claude-ai-flashcards')).toEqual(['true']);
  });

  async function saveInterruptedUpload(overrides: Partial<PendingUpload> = {}) {
    await getPendingUploadStore().save({
      files: [new File(['x'], 'lecture.pdf', { type: 'application/pdf' })],
      filename: 'lecture.pdf',
      sizeBytes: 1,
      submittedAt: Date.now(),
      recoveryToken: null,
      ownerId: 7,
      browserSession: browserSessionForGuestRecord() ?? undefined,
      aiFlag: 'false',
      ...overrides,
    });
  }

  const whoTriesAgain = [
    { who: 'the account that sent it', otherAccount: false, uploads: 2 },
    { who: 'another account', otherAccount: true, uploads: 1 },
  ];

  it.each(whoTriesAgain)(
    'resends a file resumed from the Continue banner on Try again only for the account that sent it: $who',
    async ({ otherAccount, uploads }) => {
      await saveInterruptedUpload();
      const fetchMock = stubServer([networkDrop, deckResponse(64)]);
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
      const retry = await screen.findByRole('button', { name: 'Try again' });

      if (otherAccount) signInElsewhere();
      fireEvent.click(retry);
      await settle();

      await waitFor(() =>
        expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(uploads)
      );
    }
  );

  it.each(whoTriesAgain)(
    'resends a file handed over from Print or CSV on Try again only for the account that sent it: $who',
    async ({ otherAccount, uploads }) => {
      const fetchMock = stubServer([networkDrop, deckResponse(40)]);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <MemoryRouter
          initialEntries={[
            {
              pathname: '/upload',
              state: {
                handoffFile: new File(['# notes'], 'notes.zip', {
                  type: 'application/zip',
                }),
              },
            },
          ]}
        >
          <QueryClientProvider client={queryClient}>
            <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
          </QueryClientProvider>
        </MemoryRouter>
      );
      const retry = await screen.findByRole('button', { name: 'Try again' });

      if (otherAccount) signInElsewhere();
      fireEvent.click(retry);
      await settle();

      await waitFor(() =>
        expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(uploads)
      );
    }
  );

  it('resumes an interrupted Claude resend with AI on and two pages make one card off', async () => {
    stubLeavingPage();
    const fetchMock = stubServer([
      pdfQuestion,
      new Promise<never>(() => {}),
      asyncJobAccepted,
    ]);
    const first = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    fireEvent.click(await tapPdfQuestionAi(first.container));
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2)
    );
    first.unmount();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));

    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(3)
    );
    const resumed = callsTo(fetchMock, '/api/upload/file')[2][1]
      .body as FormData;
    expect(resumed.getAll('claude-ai-flashcards')).toEqual(['true']);
    expect(resumed.getAll('pdf-page-pairs')).toEqual(['false']);
  });

  function returnFromPassCheckout() {
    const locationStub = {
      href: 'http://localhost/upload?from=pass&session_id=cs_return',
      origin: 'http://localhost',
      search: '?from=pass&session_id=cs_return',
    };
    vi.stubGlobal('location', locationStub);
    return locationStub;
  }

  function deckInMyDecks(createdAt: number) {
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
      getUploads: vi.fn().mockResolvedValue([
        {
          id: '41',
          size_mb: 1,
          owner: 7,
          key: 'lecture-deck-key',
          filename: 'lecture',
          object_id: 'obj-41',
          created_at: new Date(createdAt).toISOString(),
          source: null,
        },
      ]),
      getHeldDeck: vi.fn().mockResolvedValue(null),
      getCheckoutPrices: vi.fn().mockResolvedValue(null),
    } as unknown as ReturnType<typeof get2ankiApi>);
  }

  it('offers a signed-in buyer back from a Day Pass checkout the Claude resend an older page saved, not the deck that file already made', async () => {
    const tappedAt = Date.now();
    returnFromPassCheckout();
    deckInMyDecks(tappedAt - 20_000);
    await saveInterruptedUpload({
      submittedAt: tappedAt,
      aiFlag: 'true',
      claudeResend: true,
    });
    const fetchMock = stubServer([asyncJobAccepted]);
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));

    const resent = await nthUpload(fetchMock, 1);
    expect(resent.getAll('claude-ai-flashcards')).toEqual(['true']);
    expect(resent.getAll('pdf-page-pairs')).toEqual(['false']);
    expect(resent.getAll('kept-owner')).toEqual(['7']);
    expect(
      screen.queryByText(
        "Your download didn't finish. The deck is saved to My decks."
      )
    ).toBeNull();
  });

  it('shows the deck a Claude resend made once the page reloads, instead of sending it again', async () => {
    const sentAt = Date.now() - 60_000;
    deckInMyDecks(sentAt + 30_000);
    await saveInterruptedUpload({
      submittedAt: sentAt,
      aiFlag: 'true',
      claudeResend: true,
      offeredAtServerMs: sentAt - 5000,
    });
    const fetchMock = stubServer([]);
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);

    expect(
      await screen.findByRole('link', { name: 'Download deck' })
    ).toHaveAttribute('href', '/api/download/u/lecture-deck-key');
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(0);
  });

  const HOUR_MS = 60 * 60 * 1000;

  const serverDate = (ms: number) => ({ Date: new Date(ms).toUTCString() });

  function myDecks(
    decks: Array<{ key: string; filename: string; createdAt: number }>
  ) {
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
      getUploads: vi.fn().mockResolvedValue(
        decks.map((deck, index) => ({
          id: String(index + 50),
          size_mb: 1,
          owner: 7,
          key: deck.key,
          filename: deck.filename,
          object_id: `obj-${index}`,
          created_at: new Date(deck.createdAt).toISOString(),
          source: null,
        }))
      ),
      getHeldDeck: vi.fn().mockResolvedValue(null),
      getCheckoutPrices: vi.fn().mockResolvedValue(null),
    } as unknown as ReturnType<typeof get2ankiApi>);
  }

  const interruptedResendCases: Array<[string, string, number, boolean]> = [
    ['in step with the server', 'its Claude deck was made', 0, true],
    ['in step with the server', 'no Claude deck was made', 0, false],
    [
      'three hours ahead of the server',
      'its Claude deck was made',
      3 * HOUR_MS,
      true,
    ],
    [
      'three hours ahead of the server',
      'no Claude deck was made',
      3 * HOUR_MS,
      false,
    ],
    [
      'three hours behind the server',
      'its Claude deck was made',
      -3 * HOUR_MS,
      true,
    ],
    [
      'three hours behind the server',
      'no Claude deck was made',
      -3 * HOUR_MS,
      false,
    ],
  ];

  const RECOVERED_NOTE =
    "Your download didn't finish. The deck is saved to My decks.";

  async function expectOneClaudeRun(
    fetchMock: Mock,
    claudeDeckMade: boolean,
    sendsSoFar = 2
  ) {
    if (claudeDeckMade) {
      expect(
        await screen.findByRole('link', { name: 'Download deck' })
      ).toHaveAttribute('href', '/api/download/u/notes-claude');
      expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
      await settle();
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(sendsSoFar);
      return;
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    const resent = await nthUpload(fetchMock, sendsSoFar + 1);
    expect(resent.getAll('claude-ai-flashcards')).toEqual(['true']);
    expect(resent.getAll('pdf-page-pairs')).toEqual(['false']);
    await settle();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(sendsSoFar + 1);
    expect(screen.queryByText(RECOVERED_NOTE)).toBeNull();
  }

  const neverAnswered = () => new Promise<never>(() => {});

  function notesDecks(serverNow: number, claudeDeckMade: boolean) {
    myDecks([
      {
        key: 'notes-earlier',
        filename: 'notes',
        createdAt: serverNow - 400,
      },
      ...(claudeDeckMade
        ? [
            {
              key: 'notes-claude',
              filename: 'notes',
              createdAt: serverNow + 40_000,
            },
          ]
        : []),
    ]);
  }

  async function startEmptyStateRescue(fetchMock: Mock, sendsAfter: number) {
    const page = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(page.container, ['notes.html']);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Make cards with AI' })
    );
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(sendsAfter)
    );
    return page;
  }

  it.each(interruptedResendCases)(
    'runs a resumed Claude resend that a second reload cut off once, with the browser clock %s, when %s',
    async (_clock, _outcome, browserAhead, claudeDeckMade) => {
      stubLeavingPage();
      const serverNow = Date.now() - browserAhead;
      const fetchMock = stubServer([
        jsonAnswer(400, emptyExport, serverDate(serverNow)),
        neverAnswered(),
        neverAnswered(),
        asyncJobAccepted,
      ]);
      myDecks([]);
      const first = await startEmptyStateRescue(fetchMock, 2);
      first.unmount();
      notesDecks(serverNow, false);
      const second = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
      await waitFor(() =>
        expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(3)
      );
      second.unmount();
      notesDecks(serverNow, claudeDeckMade);

      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);

      await expectOneClaudeRun(fetchMock, claudeDeckMade, 3);
    }
  );

  it.each(interruptedResendCases)(
    'runs a Claude resend that Try again sent and a reload cut off once, with the browser clock %s, when %s',
    async (_clock, _outcome, browserAhead, claudeDeckMade) => {
      stubLeavingPage();
      const serverNow = Date.now() - browserAhead;
      const fetchMock = stubServer([
        jsonAnswer(400, emptyExport, serverDate(serverNow)),
        networkDrop,
        neverAnswered(),
        asyncJobAccepted,
      ]);
      myDecks([]);
      const first = await startEmptyStateRescue(fetchMock, 2);
      fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
      await waitFor(() =>
        expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(3)
      );
      first.unmount();
      notesDecks(serverNow, claudeDeckMade);

      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);

      await expectOneClaudeRun(fetchMock, claudeDeckMade, 3);
    }
  );

  it('offers Continue and sends nothing for an interrupted Claude resend whose offering answer had no server time', async () => {
    stubLeavingPage();
    const fetchMock = stubServer([
      jsonAnswer(400, emptyExport),
      neverAnswered(),
      asyncJobAccepted,
    ]);
    myDecks([]);
    const first = await startEmptyStateRescue(fetchMock, 2);
    first.unmount();
    notesDecks(Date.now(), true);

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);

    expect(
      await screen.findByRole('button', { name: 'Continue' })
    ).toBeInTheDocument();
    await settle();
    expect(screen.queryByRole('link', { name: 'Download deck' })).toBeNull();
    expect(screen.queryByText(RECOVERED_NOTE)).toBeNull();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2);
  });

  it.each([
    ['with the deck made', '5c1d7e2a-9b3f-4a6e-8d2c-7f1e3b9a4c60'],
    ['with the files only', null],
  ])(
    'offers nothing from a guest upload a closed browser left behind, %s',
    async (_kept, token) => {
      setUserLocals(signedOut);
      await saveInterruptedUpload({ recoveryToken: token, ownerId: null });
      document.cookie =
        '2anki_deck_session=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
      const getAnonymousRecoveredDeck = vi
        .fn()
        .mockResolvedValue(new Blob(['apkg']));
      mockGet2ankiApi.mockReturnValue({
        startPassCheckout: vi.fn(),
        getUploads: vi.fn().mockResolvedValue([]),
        getHeldDeck: vi.fn().mockResolvedValue(null),
        getAnonymousRecoveredDeck,
      } as unknown as ReturnType<typeof get2ankiApi>);
      stubServer([]);

      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);

      await waitFor(async () =>
        expect(await getPendingUploadStore().load()).toBeNull()
      );
      await settle();
      expect(getAnonymousRecoveredDeck).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
      expect(screen.queryByText(/lecture/)).toBeNull();
    }
  );

  it('shows the deck a signed-out Claude resend made, found by its recovery token, when its offering answer had no server time', async () => {
    const token = '5c1d7e2a-9b3f-4a6e-8d2c-7f1e3b9a4c60';
    setUserLocals(signedOut);
    await saveInterruptedUpload({
      recoveryToken: token,
      ownerId: null,
      aiFlag: 'true',
      claudeResend: true,
    });
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:recovered');
    const getAnonymousRecoveredDeck = vi
      .fn()
      .mockResolvedValue(new Blob(['apkg']));
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getUploads: vi.fn().mockResolvedValue([]),
      getHeldDeck: vi.fn().mockResolvedValue(null),
      getAnonymousRecoveredDeck,
    } as unknown as ReturnType<typeof get2ankiApi>);
    const fetchMock = stubServer([]);

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);

    expect(
      await screen.findByRole('link', { name: 'Download deck' })
    ).toHaveAttribute('href', 'blob:recovered');
    expect(getAnonymousRecoveredDeck).toHaveBeenCalledWith(token);
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    await settle();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(0);
  });

  it.each(interruptedResendCases)(
    'runs an interrupted empty-state Make cards with AI once after a reload, with the browser clock %s, when %s',
    async (_clock, _outcome, browserAhead, claudeDeckMade) => {
      stubLeavingPage();
      const serverNow = Date.now() - browserAhead;
      const fetchMock = stubServer([
        jsonAnswer(400, emptyExport, serverDate(serverNow)),
        new Promise<never>(() => {}),
        asyncJobAccepted,
      ]);
      const first = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      await submitFiles(first.container, ['notes.html']);
      fireEvent.click(
        await screen.findByRole('button', { name: 'Make cards with AI' })
      );
      await waitFor(() =>
        expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2)
      );
      first.unmount();
      myDecks([
        {
          key: 'notes-earlier',
          filename: 'notes',
          createdAt: serverNow - 2 * HOUR_MS,
        },
        ...(claudeDeckMade
          ? [
              {
                key: 'notes-claude',
                filename: 'notes',
                createdAt: serverNow + 40_000,
              },
            ]
          : []),
      ]);

      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);

      await expectOneClaudeRun(fetchMock, claudeDeckMade);
    }
  );

  const wordLayoutQuestion = {
    code: 'choose_word_layout',
    card_count: 6,
    blank_count: 6,
    layouts: [
      {
        layout: 'line-break',
        cards: 3,
        filled: 3,
        sample: { front: 'Frontal bone', back: 'Forms the forehead' },
      },
    ],
    best: 'line-break',
    saved_layout: null,
    saved_missed: false,
  };

  it.each(interruptedResendCases)(
    "runs an interrupted Word layout picker's Claude pick once after a reload, with the browser clock %s, when %s",
    async (_clock, _outcome, browserAhead, claudeDeckMade) => {
      stubLeavingPage();
      const serverNow = Date.now() - browserAhead;
      const fetchMock = stubServer([
        jsonAnswer(409, wordLayoutQuestion, serverDate(serverNow)),
        neverAnswered(),
        asyncJobAccepted,
      ]);
      const first = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      await submitFiles(first.container, ['notes.docx']);
      fireEvent.click(
        await screen.findByRole('radio', { name: 'Let AI write the cards' })
      );
      fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));
      const claudePick = await nthUpload(fetchMock, 2);
      expect(claudePick.getAll('claude-ai-flashcards')).toEqual(['true']);
      first.unmount();
      notesDecks(serverNow, claudeDeckMade);

      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);

      await expectOneClaudeRun(fetchMock, claudeDeckMade);
    }
  );

  const DROP_AGAIN_NOTICE =
    'Your pass is active. Drop your file again to get every card.';

  function deferred<T>() {
    let resolve: (value: T) => void = () => {};
    const promise = new Promise<T>((settle) => {
      resolve = settle;
    });
    return { promise, resolve };
  }

  it.each([
    ['before the pass check answers', true],
    ['after the pass check answers', false],
  ])(
    'gives a signed-out buyer back from a Day Pass checkout, with a Claude resend saved by the removed offer, the drop-again notice and a Continue that sends nothing until tapped, when the saved file loads %s',
    async (_order, loadFirst) => {
      setUserLocals(signedOut);
      vi.stubGlobal('location', {
        search: '?pass_session=cs_offer',
        href: 'http://localhost/upload?pass_session=cs_offer',
        origin: 'http://localhost',
      });
      await saveInterruptedUpload({
        recoveryToken: null,
        ownerId: null,
        aiFlag: 'true',
        claudeResend: true,
      });
      const store = getPendingUploadStore();
      const loadSaved = store.load;
      const storeOpened = deferred<void>();
      store.load = () => storeOpened.promise.then(loadSaved);
      const heldAnswered = deferred<Response>();
      const claimHeldDeckWithPass = vi.fn(() => heldAnswered.promise);
      const resumeAiPreview = vi.fn().mockResolvedValue(statusResponse(404));
      mockGet2ankiApi.mockReturnValue({
        startPassCheckout: vi.fn(),
        getUploads: vi.fn().mockResolvedValue([]),
        getHeldDeck: vi.fn().mockResolvedValue(null),
        getCheckoutPrices: vi.fn().mockResolvedValue(null),
        claimHeldDeckWithPass,
        resumeAiPreview,
      } as unknown as ReturnType<typeof get2ankiApi>);
      const fetchMock = stubServer([]);
      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);
      await waitFor(() => expect(claimHeldDeckWithPass).toHaveBeenCalled());

      if (loadFirst) {
        storeOpened.resolve();
        await settle();
        heldAnswered.resolve(statusResponse(404));
      } else {
        heldAnswered.resolve(statusResponse(404));
        await screen.findByText(DROP_AGAIN_NOTICE);
        storeOpened.resolve();
      }
      await settle();

      expect(screen.getByText(DROP_AGAIN_NOTICE)).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Continue' })
      ).toBeInTheDocument();
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(0);
    }
  );

  function stubSignedOutPassReturn() {
    setUserLocals(signedOut);
    vi.stubGlobal('location', {
      search: '?pass_session=cs_return',
      href: 'http://localhost/upload?pass_session=cs_return',
      origin: 'http://localhost',
    });
  }

  it.each([
    {
      row: 'with a recovery token, the deck it made and no drop-again notice',
      recoveryToken: '0b7e4c2a-3f1d-4e9a-8c6b-5d2f1a7e9c30',
    },
    {
      row: 'without a recovery token, the drop-again notice and a Continue',
      recoveryToken: null,
    },
  ])(
    'gives a signed-out buyer back from a Day Pass checkout with no held deck and an ordinary saved file $row, sending nothing until tapped',
    async ({ recoveryToken }) => {
      stubSignedOutPassReturn();
      await saveInterruptedUpload({
        recoveryToken,
        ownerId: null,
        claudeResend: false,
      });
      globalThis.URL.createObjectURL = vi.fn(() => 'blob:recovered');
      const getAnonymousRecoveredDeck = vi
        .fn()
        .mockResolvedValue(new Blob(['apkg']));
      mockGet2ankiApi.mockReturnValue({
        startPassCheckout: vi.fn(),
        getUploads: vi.fn().mockResolvedValue([]),
        getHeldDeck: vi.fn().mockResolvedValue(null),
        getCheckoutPrices: vi.fn().mockResolvedValue(null),
        claimHeldDeckWithPass: vi.fn().mockResolvedValue(statusResponse(404)),
        resumeAiPreview: vi.fn().mockResolvedValue(statusResponse(404)),
        getAnonymousRecoveredDeck,
      } as unknown as ReturnType<typeof get2ankiApi>);
      const fetchMock = stubServer([]);

      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);

      if (recoveryToken == null) {
        expect(
          await screen.findByRole('button', { name: 'Continue' })
        ).toBeInTheDocument();
        expect(screen.getByText(DROP_AGAIN_NOTICE)).toBeInTheDocument();
        expect(
          screen.queryByRole('link', { name: 'Download deck' })
        ).toBeNull();
        expect(getAnonymousRecoveredDeck).not.toHaveBeenCalled();
      } else {
        expect(
          await screen.findByRole('link', { name: 'Download deck' })
        ).toHaveAttribute('href', 'blob:recovered');
        expect(getAnonymousRecoveredDeck).toHaveBeenCalledWith(recoveryToken);
        expect(screen.queryByText(DROP_AGAIN_NOTICE)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
      }
      await settle();
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(0);
    }
  );

  const SAVED_RECOVERY_TOKEN = '5c1d9e2f-7a4b-4c3e-9f8a-2b6d0e1c7a54';

  it.each([
    {
      row: 'after a dropped upload whose deck is found straight away',
      savedToken: null,
      lookups: [new Blob(['apkg'])],
      landDeck: async (container: HTMLElement) => {
        await submitFiles(container, ['lecture.pdf']);
      },
    },
    {
      row: 'after a dropped upload whose deck is found on Try again',
      savedToken: null,
      lookups: [null, new Blob(['apkg'])],
      landDeck: async (container: HTMLElement) => {
        await submitFiles(container, ['lecture.pdf']);
        fireEvent.click(
          await screen.findByRole('button', { name: 'Try again' })
        );
      },
    },
    {
      row: 'after Continue on a saved file whose first lookup found nothing',
      savedToken: SAVED_RECOVERY_TOKEN,
      lookups: [null, new Blob(['apkg'])],
      landDeck: async () => {
        fireEvent.click(
          await screen.findByRole('button', { name: 'Continue' })
        );
      },
    },
  ])(
    "clears the drop-again notice when a signed-out pass buyer's deck lands by its recovery token $row",
    async ({ savedToken, lookups, landDeck }) => {
      stubSignedOutPassReturn();
      if (savedToken != null) {
        await saveInterruptedUpload({
          recoveryToken: savedToken,
          ownerId: null,
          claudeResend: false,
        });
      }
      globalThis.URL.createObjectURL = vi.fn(() => 'blob:recovered');
      const getAnonymousRecoveredDeck = vi.fn();
      for (const lookup of lookups) {
        getAnonymousRecoveredDeck.mockResolvedValueOnce(lookup);
      }
      mockGet2ankiApi.mockReturnValue({
        startPassCheckout: vi.fn(),
        getUploads: vi.fn().mockResolvedValue([]),
        getHeldDeck: vi.fn().mockResolvedValue(null),
        getCheckoutPrices: vi.fn().mockResolvedValue(null),
        claimHeldDeckWithPass: vi.fn().mockResolvedValue(statusResponse(404)),
        resumeAiPreview: vi.fn().mockResolvedValue(statusResponse(404)),
        getAnonymousRecoveredDeck,
      } as unknown as ReturnType<typeof get2ankiApi>);
      stubServer([networkDrop]);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      expect(await screen.findByText(DROP_AGAIN_NOTICE)).toBeInTheDocument();

      await landDeck(container);

      expect(
        await screen.findByRole('link', { name: 'Download deck' })
      ).toHaveAttribute('href', 'blob:recovered');
      expect(getAnonymousRecoveredDeck).toHaveBeenCalledTimes(lookups.length);
      expect(screen.queryByText(DROP_AGAIN_NOTICE)).toBeNull();
    }
  );

  it.each([
    {
      row: 'the held deck is delivered',
      held: () => apkgResumeResponse(),
      preview: () => statusResponse(404),
    },
    {
      row: 'the AI preview resume answers with the deck',
      held: () => statusResponse(404),
      preview: () => apkgResumeResponse(),
    },
  ])(
    'lands the deck for a signed-out buyer back from a Day Pass checkout with an ordinary saved file, offers no Continue and clears the saved file, when $row',
    async ({ held, preview }) => {
      stubSignedOutPassReturn();
      await saveInterruptedUpload({
        recoveryToken: null,
        ownerId: null,
        claudeResend: false,
      });
      globalThis.URL.createObjectURL = vi.fn(() => 'blob:deck');
      mockGet2ankiApi.mockReturnValue({
        startPassCheckout: vi.fn(),
        getUploads: vi.fn().mockResolvedValue([]),
        getHeldDeck: vi.fn().mockResolvedValue(null),
        getCheckoutPrices: vi.fn().mockResolvedValue(null),
        claimHeldDeckWithPass: vi.fn().mockResolvedValue(held()),
        resumeAiPreview: vi.fn().mockResolvedValue(preview()),
      } as unknown as ReturnType<typeof get2ankiApi>);
      const fetchMock = stubServer([]);

      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);

      expect(
        await screen.findByText('Your deck is ready: 58 cards.')
      ).toBeInTheDocument();
      await settle();
      expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
      expect(screen.queryByText(DROP_AGAIN_NOTICE)).toBeNull();
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(0);
      expect(await getPendingUploadStore().load()).toBeNull();
    }
  );

  it('holds a Claude resend and says why when reading the account takes longer than two seconds', async () => {
    const fetchMock = stubServer([pdfQuestion]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    const claude = await tapPdfQuestionAi(container);

    readLocalsAgain.mockReturnValue(new Promise(() => {}));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(claude);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
    } finally {
      vi.useRealTimers();
    }

    expect(await screen.findByText(UNCONFIRMED)).toBeInTheDocument();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
  });

  it('still sends a structure choice under the account the page shows when the account cannot be read', async () => {
    const fetchMock = stubServer([
      jsonAnswer(400, {
        ...emptyExport,
        rescue: [{ rule: 'heading', cards: 2 }],
      }),
      deckResponse(2),
    ]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['notes.html']);
    const pick = await screen.findByRole('button', {
      name: 'Make 2 cards from the headings',
    });

    failAccountRead();
    fireEvent.click(pick);

    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2)
    );
  });

  it('sends nothing when Try a different file is chosen while the account is read again', async () => {
    const fetchMock = stubServer([pdfQuestion]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    const claude = await tapPdfQuestionAi(container);

    const release = holdAccountRead();
    fireEvent.click(claude);
    fireEvent.click(
      screen.getByRole('button', { name: 'Try a different file' })
    );
    await act(async () => release());
    await settle();

    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
  });

  it('puts a line saying why in place of the structure choices once another account signs in on this page', async () => {
    stubServer([
      jsonAnswer(400, {
        ...emptyExport,
        rescue: [{ rule: 'heading', cards: 2 }],
      }),
    ]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    await submitFiles(container, ['notes.html']);
    await screen.findByRole('button', {
      name: 'Make 2 cards from the headings',
    });

    setUserLocals(otherPassHolder);
    rerenderWithAi(false);

    expect(
      screen.getByText(OTHER_ACCOUNT_LINE, { selector: 'p' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Make 2 cards from the headings' })
    ).toBeNull();
  });

  it('puts a line saying why in place of Try again once another account signs in on this page', async () => {
    stubServer([networkDrop]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    await submitFiles(container, ['lecture.pdf']);
    await screen.findByRole('button', { name: 'Try again' });

    setUserLocals(otherPassHolder);
    rerenderWithAi(false);

    expect(
      screen.getByText(OTHER_ACCOUNT_LINE, { selector: 'p' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it("frees a visitor's AI preview once they sign in from another tab", async () => {
    setUserLocals(signedOutWithAiPreview);
    stubServer([
      jsonAnswer(200, {
        kind: 'ai_preview',
        cards: [{ front: 'What does the Krebs cycle make?', back: 'ATP' }],
      }),
    ]);
    const { container, rerenderWithAi } = renderFormKeepingCache(true);
    await submitFiles(container, ['lecture.pdf']);
    await screen.findByRole('button', { name: 'Continue without AI' });

    setUserLocals(otherPassHolder);
    rerenderWithAi(true);

    expect(
      screen.getByText(SIGNED_IN_LINE, { selector: 'p' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Continue without AI' })
    ).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Choose the file again' })
    ).toBeInTheDocument();
  });

  it('says the session signed out once the account that sent the file signs out on this page', async () => {
    stubServer([
      jsonAnswer(400, {
        ...emptyExport,
        rescue: [{ rule: 'heading', cards: 2 }],
      }),
    ]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    await submitFiles(container, ['notes.html']);
    await screen.findByRole('button', {
      name: 'Make 2 cards from the headings',
    });

    setUserLocals(signedOut);
    rerenderWithAi(false);

    expect(
      screen.getByText(SIGNED_OUT_LINE, { selector: 'p' })
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/login?redirect=/upload'
    );
  });

  it('opens the file picker on a fresh drop zone from Choose the file again', async () => {
    stubServer([
      jsonAnswer(400, {
        ...emptyExport,
        rescue: [{ rule: 'heading', cards: 2 }],
      }),
    ]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    await submitFiles(container, ['notes.html']);
    await screen.findByRole('button', {
      name: 'Make 2 cards from the headings',
    });
    setUserLocals(otherPassHolder);
    rerenderWithAi(false);
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const pickerOpened = vi.fn();
    input.addEventListener('click', pickerOpened);

    const labelLeftAlone = fireEvent.click(
      screen.getByRole('button', { name: 'Choose the file again' })
    );

    expect(pickerOpened).toHaveBeenCalledTimes(1);
    expect(labelLeftAlone).toBe(false);
    expect(
      screen.queryByText(OTHER_ACCOUNT_LINE, { selector: 'p' })
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Make 2 cards from the headings' })
    ).toBeNull();
  });

  it('never gives a file the server converted for one account to the account that signs in next, after the first account read failed', async () => {
    accountReadFailed(otherPassHolder);
    const fetchMock = stubServer([
      jsonAnswer(
        400,
        { ...emptyExport, rescue: [{ rule: 'heading', cards: 2 }] },
        sentBy('7')
      ),
    ]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    await submitFiles(container, ['notes.html']);
    await settle();
    rerenderWithAi(false);

    expect(
      await screen.findByText(OTHER_ACCOUNT_LINE, { selector: 'p' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Make 2 cards from the headings' })
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Make cards with AI' })
    ).toBeNull();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
  });

  it('holds Try again for a file whose upload got no answer while the page had no account data, and says why', async () => {
    accountReadFailed(passHolder);
    const fetchMock = stubServer([networkDrop, deckResponse(64)]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['lecture.pdf']);

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    expect(
      await screen.findByText(SENDER_UNKNOWN, { selector: 'p' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Choose the file again' })
    ).toBeInTheDocument();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
  });

  it.each([
    [
      'an empty deck',
      '7',
      async () => {
        accountReadFailed(passHolder);
        const fetchMock = stubServer([
          jsonAnswer(
            400,
            { ...emptyExport, rescue: [{ rule: 'heading', cards: 2 }] },
            sentBy('7')
          ),
          deckResponse(2),
        ]);
        const { container } = renderUploadForm(
          <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
        );
        await submitFiles(container, ['notes.html']);
        fireEvent.click(
          await screen.findByRole('button', {
            name: 'Make 2 cards from the headings',
          })
        );
        return nthUpload(fetchMock, 2);
      },
    ],
    [
      'the PDF question',
      '7',
      async () => {
        accountReadFailed(passHolder);
        const fetchMock = stubServer([
          jsonAnswer(
            409,
            { code: 'choose_pdf_mode', reason: 'no_text', page_count: 14 },
            sentBy('7')
          ),
          deckResponse(14),
        ]);
        const { container } = renderUploadForm(
          <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
        );
        await submitFiles(container, ['scan.pdf']);
        fireEvent.click(
          await screen.findByRole('button', { name: 'One card per page' })
        );
        return nthUpload(fetchMock, 2);
      },
    ],
    [
      "a visitor's AI preview",
      'none',
      async () => {
        accountReadFailed(signedOutWithAiPreview);
        const fetchMock = stubServer([
          jsonAnswer(
            200,
            {
              kind: 'ai_preview',
              cards: [
                { front: 'What does the Krebs cycle make?', back: 'ATP' },
              ],
            },
            sentBy('none')
          ),
          deckResponse(3),
        ]);
        const { container } = renderUploadForm(
          <UploadForm setErrorMessage={vi.fn()} aiOn />
        );
        await submitFiles(container, ['lecture.pdf']);
        fireEvent.click(
          await screen.findByRole('button', { name: 'Continue without AI' })
        );
        return nthUpload(fetchMock, 2);
      },
    ],
    [
      'a locked PDF',
      '7',
      async () => {
        accountReadFailed(passHolder);
        const fetchMock = vi.fn((url: string) => {
          if (url === '/api/ai/credits') {
            return Promise.resolve(creditsResponse(1347));
          }
          if (url === '/api/upload/file') {
            return Promise.resolve({
              ...needsPassword,
              headers: new Headers({
                'Content-Type': 'application/json',
                ...sentBy('7'),
              }),
            });
          }
          if (url === '/api/upload/retry-with-credential') {
            return Promise.resolve(deckResponse(5));
          }
          return Promise.resolve(new Response(null, { status: 204 }));
        });
        vi.stubGlobal('fetch', fetchMock);
        const { container } = renderUploadForm(
          <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
        );
        await submitFiles(container, ['locked.pdf']);
        await unlockWithPassword();
        return nthUpload(fetchMock, 1, '/api/upload/retry-with-credential');
      },
    ],
  ] as Array<[string, string, () => Promise<FormData>]>)(
    'takes the sender from the server on %s, and sends the kept file back as it',
    async (_kind, owner, resend) => {
      expect((await resend()).getAll('kept-owner')).toEqual([owner]);
    }
  );

  const refusedFor = (signedIn: boolean) =>
    jsonAnswer(409, {
      code: 'owner_changed',
      message:
        'You switched accounts since this file was sent, so nothing was converted. Choose the file again.',
      signed_in: signedIn,
    });
  const ownerChanged = refusedFor(true);

  // The account read after a refusal still answers with the account the page
  // already shows, so only the server's answer can say what changed.
  function readStillShowsTheOldAccount() {
    readLocalsAgain.mockResolvedValue(answered(passHolder));
  }

  const otherFreeSignedIn = {
    user: { id: 11, email: 'other-free@example.com' },
    locals: { owner: 11, patreon: false, subscriber: false },
    features: {},
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  async function nthUpload(
    fetchMock: Mock,
    n: number,
    url = '/api/upload/file'
  ): Promise<FormData> {
    await waitFor(() =>
      expect(callsTo(fetchMock, url).length).toBeGreaterThanOrEqual(n)
    );
    return callsTo(fetchMock, url)[n - 1][1].body as FormData;
  }

  async function submitAndTap(
    files: string[],
    answers: UploadAnswer[],
    button: string,
    aiOn = false
  ): Promise<Mock> {
    const fetchMock = stubServer(answers);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={aiOn} />
    );
    await submitFiles(container, files);
    fireEvent.click(await screen.findByRole('button', { name: button }));
    return fetchMock;
  }

  function dropOnPage(dataTransfer: unknown) {
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    act(() => {
      document.body.dispatchEvent(event);
    });
  }

  const visitorPreview = jsonAnswer(200, {
    kind: 'ai_preview',
    cards: [{ front: 'What does the Krebs cycle make?', back: 'ATP' }],
  });

  const resendsOfKeptFiles: Array<[string, string, () => Promise<FormData>]> = [
    [
      "the empty state's Make cards with AI",
      '7',
      async () => {
        stubLeavingPage();
        const fetchMock = await submitAndTap(
          ['notes.html'],
          [jsonAnswer(400, emptyExport), asyncJobAccepted],
          'Make cards with AI'
        );
        return nthUpload(fetchMock, 2);
      },
    ],
    [
      "the PDF question's Make cards with AI",
      '7',
      async () => {
        stubLeavingPage();
        const fetchMock = await submitAndTap(
          ['lecture.pdf'],
          [pdfQuestion, asyncJobAccepted],
          'Make cards with AI'
        );
        return nthUpload(fetchMock, 2);
      },
    ],
    [
      'a structure choice',
      '7',
      async () => {
        const fetchMock = await submitAndTap(
          ['notes.html'],
          [
            jsonAnswer(400, {
              ...emptyExport,
              rescue: [{ rule: 'heading', cards: 2 }],
            }),
            deckResponse(2),
          ],
          'Make 2 cards from the headings'
        );
        return nthUpload(fetchMock, 2);
      },
    ],
    [
      'a PDF answer',
      '7',
      async () => {
        const fetchMock = await submitAndTap(
          ['lecture.pdf'],
          [pdfQuestion, deckResponse(14)],
          'One card per page'
        );
        return nthUpload(fetchMock, 2);
      },
    ],
    [
      'Try again',
      '7',
      async () => {
        const fetchMock = await submitAndTap(
          ['lecture.pdf'],
          [networkDrop, deckResponse(64)],
          'Try again'
        );
        return nthUpload(fetchMock, 2);
      },
    ],
    [
      "a visitor's Continue without AI",
      'none',
      async () => {
        setUserLocals(signedOutWithAiPreview);
        const fetchMock = await submitAndTap(
          ['lecture.pdf'],
          [visitorPreview, deckResponse(3)],
          'Continue without AI',
          true
        );
        return nthUpload(fetchMock, 2);
      },
    ],
    [
      'the Continue banner',
      '7',
      async () => {
        await saveInterruptedUpload();
        const fetchMock = stubServer([deckResponse(64)]);
        renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);
        fireEvent.click(
          await screen.findByRole('button', { name: 'Continue' })
        );
        return nthUpload(fetchMock, 1);
      },
    ],
    [
      'a password unlock',
      '7',
      async () => {
        const fetchMock = stubLockedPdfServer(5);
        const { container } = renderUploadForm(
          <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
        );
        await submitFiles(container, ['locked.pdf']);
        await unlockWithPassword();
        return nthUpload(fetchMock, 1, '/api/upload/retry-with-credential');
      },
    ],
  ];

  it.each(resendsOfKeptFiles)(
    'names the account that sent the file on %s',
    async (_path, owner, resend) => {
      expect((await resend()).getAll('kept-owner')).toEqual([owner]);
    }
  );

  it('names no account on a fresh upload', async () => {
    const fetchMock = stubServer([deckResponse(64)]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['lecture.pdf']);

    expect((await nthUpload(fetchMock, 1)).has('kept-owner')).toBe(false);
  });

  it('names no account on a file handed over from Print or CSV', async () => {
    const fetchMock = stubServer([deckResponse(40)]);
    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/upload',
            state: {
              handoffFile: new File(['# notes'], 'notes.zip', {
                type: 'application/zip',
              }),
            },
          },
        ]}
      >
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
        </QueryClientProvider>
      </MemoryRouter>
    );

    expect((await nthUpload(fetchMock, 1)).has('kept-owner')).toBe(false);
  });

  it('tries a dropped Claude upload again under the account the page shows when the read fails, and says the session changed once the server refuses it', async () => {
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    const fetchMock = stubServer([networkDrop, ownerChanged]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn />
    );
    await submitFiles(container, ['lecture.pdf']);
    const retry = await screen.findByRole('button', { name: 'Try again' });

    readLocalsAgain
      .mockResolvedValueOnce({
        data: passHolder,
        status: 'error',
        isError: true,
      })
      .mockImplementationOnce(async () => {
        setUserLocals(otherPassHolder);
        return answered(otherPassHolder);
      });
    fireEvent.click(retry);

    const resent = await nthUpload(fetchMock, 2);
    expect(resent.getAll('claude-ai-flashcards')).toEqual(['true']);
    expect(resent.getAll('kept-owner')).toEqual(['7']);
    expect(
      await screen.findByText(OTHER_ACCOUNT_LINE, { selector: 'p' })
    ).toBeInTheDocument();
    expect(screen.queryByText("We couldn't make this deck")).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByText('Talk it through instead')).toBeNull();
  });

  it('says the visitor is signed in now when the server refuses a file they sent signed out', async () => {
    setUserLocals(signedOutWithAiPreview);
    const fetchMock = stubServer([visitorPreview, ownerChanged]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn />
    );
    await submitFiles(container, ['lecture.pdf']);
    const continueWithoutAi = await screen.findByRole('button', {
      name: 'Continue without AI',
    });

    readLocalsAgain
      .mockResolvedValueOnce({
        data: signedOutWithAiPreview,
        status: 'error',
        isError: true,
      })
      .mockImplementationOnce(async () => {
        setUserLocals(otherPassHolder);
        return answered(otherPassHolder);
      });
    fireEvent.click(continueWithoutAi);

    expect((await nthUpload(fetchMock, 2)).getAll('kept-owner')).toEqual([
      'none',
    ]);
    expect(
      await screen.findByText(SIGNED_IN_LINE, { selector: 'p' })
    ).toBeInTheDocument();
    expect(screen.queryByText("We couldn't make this deck")).toBeNull();
  });

  it('says the session signed out, from the server answer alone, when it refuses a password unlock', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url === '/api/ai/credits') {
        return Promise.resolve(creditsResponse(1347));
      }
      if (url === '/api/upload/file') return Promise.resolve(needsPassword);
      if (url === '/api/upload/retry-with-credential') {
        return Promise.resolve(refusedFor(false));
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['locked.pdf']);

    readStillShowsTheOldAccount();
    await unlockWithPassword();

    expect(
      await screen.findByText(SIGNED_OUT_LINE, { selector: 'p' })
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/login?redirect=/upload'
    );
    expect(
      screen.queryByText(
        "That didn't open the file. Check for typos and try again."
      )
    ).toBeNull();
  });

  it.each([
    [true, OTHER_ACCOUNT_LINE],
    [false, SIGNED_OUT_LINE],
  ])(
    'says what changed at once, from the server, when it refuses a resend (signed in: %s), and announces it',
    async (signedIn, line) => {
      const fetchMock = stubServer([
        jsonAnswer(400, {
          ...emptyExport,
          rescue: [{ rule: 'heading', cards: 2 }],
        }),
        refusedFor(signedIn),
      ]);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      await submitFiles(container, ['notes.html']);
      const pick = await screen.findByRole('button', {
        name: 'Make 2 cards from the headings',
      });

      readStillShowsTheOldAccount();
      fireEvent.click(pick);

      await waitFor(() =>
        expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2)
      );
      expect(
        await screen.findByText(line, { selector: 'p' })
      ).toBeInTheDocument();
      expect(container.querySelector('output')?.textContent).toBe(line);
      expect(screen.queryByText("We couldn't make this deck")).toBeNull();
    }
  );

  it("holds the empty state's Make cards with AI and says why when the account cannot be read", async () => {
    const fetchMock = stubServer([jsonAnswer(400, emptyExport)]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['notes.html']);
    const make = await screen.findByRole('button', {
      name: 'Make cards with AI',
    });

    failAccountRead();
    fireEvent.click(make);

    expect(await screen.findByText(UNCONFIRMED)).toBeInTheDocument();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
    expect(eventsNamed('upload_ai_rescue_clicked')).toEqual([]);
  });

  it("holds the PDF question's Make cards with AI and says why when the account cannot be read", async () => {
    const fetchMock = stubServer([pdfQuestion]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['lecture.pdf']);
    const make = await screen.findByRole('button', {
      name: 'Make cards with AI',
    });

    failAccountRead();
    fireEvent.click(make);

    expect(await screen.findByText(UNCONFIRMED)).toBeInTheDocument();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
  });

  it('holds Try again of a dropped Claude resend and says why when the account cannot be read', async () => {
    const fetchMock = stubServer([pdfQuestion, networkDrop]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    fireEvent.click(await tapPdfQuestionAi(container));
    const retry = await screen.findByRole('button', { name: 'Try again' });

    failAccountRead();
    fireEvent.click(retry);

    expect(await screen.findByText(UNCONFIRMED)).toBeInTheDocument();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2);
  });

  it.each([
    ['Try again', 'lecture.pdf', networkDrop, 'Try again', []],
    [
      'a PDF answer',
      'lecture.pdf',
      pdfQuestion,
      'One card per page',
      ['Two pages per card', 'Make cards with AI'],
    ],
    [
      'a structure choice',
      'notes.html',
      jsonAnswer(400, {
        ...emptyExport,
        rescue: [{ rule: 'heading', cards: 2 }],
      }),
      'Make 2 cards from the headings',
      ['Make cards with AI'],
    ],
    [
      "the empty state's Make cards with AI",
      'notes.html',
      jsonAnswer(400, emptyExport),
      'Make cards with AI',
      [],
    ],
    [
      "the PDF question's Make cards with AI",
      'lecture.pdf',
      pdfQuestion,
      'Make cards with AI',
      ['One card per page', 'Two pages per card'],
    ],
  ] as Array<[string, string, UploadAnswer, string, string[]]>)(
    'says it is checking who is signed in on %s and holds every resend button until the read answers',
    async (_path, file, answer, tapped, others) => {
      stubServer([answer]);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      await submitFiles(container, [file]);
      const button = await screen.findByRole('button', { name: tapped });

      holdAccountRead();
      fireEvent.click(button);

      const checking = await screen.findByRole('button', { name: CHECKING });
      expect(checking).toBeDisabled();
      expect(checking).toHaveAttribute('aria-busy', 'true');
      for (const other of others) {
        expect(screen.getByRole('button', { name: other })).toBeDisabled();
      }
    }
  );

  it('keeps Claude on when Try again follows a dropped answer to the question a Claude resend raised', async () => {
    stubLeavingPage();
    const fetchMock = stubServer([
      pdfQuestion,
      pdfQuestion,
      networkDrop,
      asyncJobAccepted,
    ]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    fireEvent.click(await tapPdfQuestionAi(container));
    fireEvent.click(
      await screen.findByRole('button', { name: 'One card per page' })
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    const retried = await nthUpload(fetchMock, 4);
    expect(retried.getAll('claude-ai-flashcards')).toEqual(['true']);
    expect(retried.getAll('pdf-page-pairs')).toEqual(['false']);
  });

  it('sends nothing from a Claude resend whose account check is still running when a folder is dropped', async () => {
    const fetchMock = stubServer([pdfQuestion]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    const claude = await tapPdfQuestionAi(container);

    const release = holdAccountRead();
    fireEvent.click(claude);
    dropOnPage({
      items: [
        {
          webkitGetAsEntry: () => ({
            isDirectory: true,
            isFile: false,
            name: 'notes',
          }),
        },
      ],
      files: [],
    });
    await act(async () => release());
    await settle();

    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
    expect(eventsNamed('upload_ai_rescue_clicked')).toEqual([]);
  });

  it('sends nothing from a Claude resend whose account check is still running when a file is dropped', async () => {
    const fetchMock = stubServer([pdfQuestion]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    const claude = await tapPdfQuestionAi(container);
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [],
      writable: true,
      configurable: true,
    });
    const stillReading = new File(['x'], 'notes.zip');
    Object.defineProperty(stillReading, 'arrayBuffer', {
      value: () => new Promise(() => {}),
    });

    const release = holdAccountRead();
    fireEvent.click(claude);
    dropOnPage({
      items: [
        {
          webkitGetAsEntry: () => ({
            isDirectory: false,
            isFile: true,
            name: 'notes.zip',
          }),
        },
      ],
      files: [stillReading],
    });
    await act(async () => release());
    await settle();

    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
    expect(eventsNamed('upload_ai_rescue_clicked')).toEqual([]);
  });

  it('shows the preview gate, not a sign-in line, for a Dropbox file picked after the account that sent a local file signed out', async () => {
    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    (window as unknown as { Dropbox?: unknown }).Dropbox = {
      choose: ({ success }: { success: (files: unknown[]) => void }) => {
        success([
          {
            id: 'id:9',
            name: 'lecture.pdf',
            bytes: 100,
            icon: 'page',
            isDir: false,
            link: 'https://dl.dropboxusercontent.com/x/lecture.pdf',
            linkType: 'direct',
          },
        ]);
      },
    };
    try {
      const fetchMock = stubServer([
        jsonAnswer(400, {
          ...emptyExport,
          rescue: [{ rule: 'heading', cards: 2 }],
        }),
        visitorPreview,
      ]);
      const { container, rerenderWithAi } = renderFormKeepingCache(false);
      await submitFiles(container, ['notes.html']);
      expect(
        await screen.findByRole('button', {
          name: 'Make 2 cards from the headings',
        })
      ).toBeInTheDocument();

      setUserLocals(signedOutWithAiPreview);
      rerenderWithAi(true);
      fireEvent.click(
        screen.getByRole('button', { name: 'Choose the file again' })
      );
      const dropbox = container.querySelector(
        'button[aria-label="Choose from Dropbox"]'
      ) as HTMLButtonElement;
      await act(async () => {
        dropbox.click();
      });

      await waitFor(() =>
        expect(callsTo(fetchMock, '/api/upload/dropbox')).toHaveLength(1)
      );
      expect(
        await screen.findByRole('button', { name: 'Continue without AI' })
      ).toBeInTheDocument();
      expect(screen.queryByText(SIGNED_OUT_LINE, { selector: 'p' })).toBeNull();
    } finally {
      delete (window as unknown as { Dropbox?: unknown }).Dropbox;
      process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
    }
  });

  it("sends nothing when another free account picks a structure for a free account's kept file", async () => {
    setUserLocals(freeSignedIn);
    const fetchMock = stubServer([
      jsonAnswer(400, {
        ...emptyExport,
        rescue: [{ rule: 'heading', cards: 2 }],
      }),
    ]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['notes.html']);
    const pick = await screen.findByRole('button', {
      name: 'Make 2 cards from the headings',
    });

    signInElsewhere(otherFreeSignedIn);
    fireEvent.click(pick);
    await settle();

    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
    expect(eventsNamed('upload_rescue_chosen')).toEqual([]);
  });

  it('opens the file picker from the preview gate once the session there changed', async () => {
    setUserLocals(signedOutWithAiPreview);
    stubServer([visitorPreview]);
    const { container, rerenderWithAi } = renderFormKeepingCache(true);
    await submitFiles(container, ['lecture.pdf']);
    await screen.findByRole('button', { name: 'Continue without AI' });
    setUserLocals(otherPassHolder);
    rerenderWithAi(true);
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const pickerOpened = vi.fn();
    input.addEventListener('click', pickerOpened);

    const labelLeftAlone = fireEvent.click(
      screen.getByRole('button', { name: 'Choose the file again' })
    );

    expect(pickerOpened).toHaveBeenCalledTimes(1);
    expect(labelLeftAlone).toBe(false);
  });

  it('shows no line under a deck that never had an offer once another account signs in', async () => {
    stubServer([deckResponse(40)]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    await submitFiles(container, ['notes.csv']);
    await screen.findByRole('button', { name: 'Make another deck' });

    setUserLocals(otherPassHolder);
    rerenderWithAi(false);

    expect(
      screen.queryByText(OTHER_ACCOUNT_LINE, { selector: 'p' })
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Choose the file again' })
    ).toBeNull();
  });

  it('shows no line on an empty deck that offered nothing to send again once another account signs in', async () => {
    setUserLocals(freeSignedIn);
    stubServer([jsonAnswer(400, emptyExport)]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    await submitFiles(container, ['notes.html']);
    await screen.findByText('Get AI cards with a paid plan');

    setUserLocals(otherFreeSignedIn);
    rerenderWithAi(false);

    expect(
      screen.queryByText(OTHER_ACCOUNT_LINE, { selector: 'p' })
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Choose the file again' })
    ).toBeNull();
  });

  it("puts a line in place of the empty state's Make cards with AI once a free account signs in on this page", async () => {
    stubServer([jsonAnswer(400, emptyExport)]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    await submitFiles(container, ['notes.html']);
    await screen.findByRole('button', { name: 'Make cards with AI' });

    setUserLocals(otherFreeSignedIn);
    rerenderWithAi(false);

    expect(
      screen.getByText(OTHER_ACCOUNT_LINE, { selector: 'p' })
    ).toBeInTheDocument();
    expect(screen.queryByText('Get AI cards with a paid plan')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Make cards with AI' })
    ).toBeNull();
  });

  it("says it is checking who is signed in on the preview's Continue without AI, and holds it until the read answers", async () => {
    setUserLocals(signedOutWithAiPreview);
    stubServer([visitorPreview]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn />
    );
    await submitFiles(container, ['lecture.pdf']);
    const button = await screen.findByRole('button', {
      name: 'Continue without AI',
    });

    holdAccountRead();
    fireEvent.click(button);

    const checking = await screen.findByRole('button', { name: CHECKING });
    expect(checking).toBeDisabled();
    expect(checking).toHaveAttribute('aria-busy', 'true');
  });

  it('holds Try again of a resumed Claude resend, and says why, when the account cannot be read', async () => {
    await saveInterruptedUpload({ aiFlag: 'true', claudeResend: true });
    const fetchMock = stubServer([networkDrop, asyncJobAccepted]);
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    const retry = await screen.findByRole('button', { name: 'Try again' });

    failAccountRead();
    fireEvent.click(retry);

    expect(await screen.findByText(UNCONFIRMED)).toBeInTheDocument();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
  });

  it('keeps Claude on when the account that sent it taps Try again after a resumed Claude resend', async () => {
    stubLeavingPage();
    await saveInterruptedUpload({ aiFlag: 'true', claudeResend: true });
    const fetchMock = stubServer([networkDrop, asyncJobAccepted]);
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    const retried = await nthUpload(fetchMock, 2);
    expect(retried.getAll('claude-ai-flashcards')).toEqual(['true']);
    expect(retried.getAll('pdf-page-pairs')).toEqual(['false']);
  });

  it('holds a password unlock for a file whose sender the page never learned, and says why', async () => {
    accountReadFailed(passHolder);
    const fetchMock = stubLockedPdfServer(5);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['locked.pdf']);

    await unlockWithPassword();

    expect(
      await screen.findByText(SENDER_UNKNOWN, { selector: 'p' })
    ).toBeInTheDocument();
    expect(callsTo(fetchMock, '/api/upload/retry-with-credential')).toEqual([]);
  });

  it('clears a save whose sender was never known, with no Continue banner, for a signed-in account', async () => {
    await saveInterruptedUpload({ ownerId: null, ownerUnknown: true });
    stubServer([deckResponse(64)]);
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);

    await waitFor(async () =>
      expect(await getPendingUploadStore().load()).toBeNull()
    );
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  it('holds a file left mid-upload while the page had no account data, when a signed-out page picks it up from the Continue banner', async () => {
    accountReadFailed(passHolder);
    const fetchMock = stubServer([new Promise<never>(() => {})]);
    const first = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(first.container, ['lecture.pdf']);
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1)
    );
    first.unmount();

    setUserLocals(signedOut);
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));

    expect(
      await screen.findByText(SENDER_UNKNOWN, { selector: 'p' })
    ).toBeInTheDocument();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
  });

  it('claims no change of session while the page has no account data, and still sends the kept file as the sender the server named', async () => {
    readLocalsAgain = vi.fn().mockResolvedValue({
      data: undefined,
      status: 'error',
      isError: true,
    });
    mockUseUserLocals.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error('locals'),
      isError: true,
      refetch: readLocalsAgain,
    } as unknown as ReturnType<typeof useUserLocals>);
    const fetchMock = stubServer([
      jsonAnswer(
        400,
        { ...emptyExport, rescue: [{ rule: 'heading', cards: 2 }] },
        sentBy('7')
      ),
      deckResponse(2),
    ]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await submitFiles(container, ['notes.html']);
    const pick = await screen.findByRole('button', {
      name: 'Make 2 cards from the headings',
    });
    expect(screen.queryByText(SIGNED_OUT_LINE, { selector: 'p' })).toBeNull();

    fireEvent.click(pick);

    expect((await nthUpload(fetchMock, 2)).getAll('kept-owner')).toEqual(['7']);
  });

  const liveRegion = (container: HTMLElement) =>
    container.querySelector('output')?.textContent;

  it.each([
    [
      'the empty-deck screen',
      OTHER_ACCOUNT_LINE,
      'Conversion finished, but no cards were found.',
      async () => {
        stubServer([
          jsonAnswer(400, {
            ...emptyExport,
            rescue: [{ rule: 'heading', cards: 2 }],
          }),
        ]);
        const view = renderFormKeepingCache(false);
        await submitFiles(view.container, ['notes.html']);
        await screen.findByRole('button', {
          name: 'Make 2 cards from the headings',
        });
        setUserLocals(otherPassHolder);
        view.rerenderWithAi(false);
        return view.container;
      },
    ],
    [
      'the network-error screen',
      OTHER_ACCOUNT_LINE,
      'Conversion failed.',
      async () => {
        stubServer([networkDrop]);
        const view = renderFormKeepingCache(false);
        await submitFiles(view.container, ['lecture.pdf']);
        await screen.findByRole('button', { name: 'Try again' });
        setUserLocals(otherPassHolder);
        view.rerenderWithAi(false);
        return view.container;
      },
    ],
    [
      'the AI preview',
      SIGNED_IN_LINE,
      '',
      async () => {
        setUserLocals(signedOutWithAiPreview);
        stubServer([visitorPreview]);
        const view = renderFormKeepingCache(true);
        await submitFiles(view.container, ['lecture.pdf']);
        await screen.findByRole('button', { name: 'Continue without AI' });
        setUserLocals(otherPassHolder);
        view.rerenderWithAi(true);
        return view.container;
      },
    ],
    [
      'the PDF question',
      OTHER_ACCOUNT_LINE,
      "We can't tell questions from answers in this PDF.",
      async () => {
        stubServer([pdfQuestion]);
        const view = renderFormKeepingCache(false);
        await submitFiles(view.container, ['scan.pdf']);
        await screen.findByRole('button', { name: 'One card per page' });
        setUserLocals(otherPassHolder);
        view.rerenderWithAi(false);
        return view.container;
      },
    ],
  ] as Array<[string, string, string, () => Promise<HTMLElement>]>)(
    'announces the line on %s once the page shows another session, after what the screen says',
    async (_screen, line, status, showSwitch) => {
      const container = await showSwitch();

      expect(screen.getByText(line, { selector: 'p' })).toBeVisible();
      expect(liveRegion(container)).toBe(
        status === '' ? line : `${status} ${line}`
      );
    }
  );

  it('joins the status and the line with a Japanese full stop and no space in Japanese', async () => {
    stubServer([networkDrop]);
    const view = renderFormKeepingCache(false);
    await submitFiles(view.container, ['lecture.pdf']);
    await screen.findByRole('button', { name: 'Try again' });
    setUserLocals(otherPassHolder);
    view.rerenderWithAi(false);

    try {
      await act(async () => {
        await i18n.changeLanguage('ja');
      });

      expect(liveRegion(view.container)).toBe(
        '変換に失敗しました。今は別のアカウントでログインしています。そのアカウントで変換するには、ファイルをもう一度選んでください。'
      );
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('keeps the shown switch line out of any live region but the page one', async () => {
    stubServer([
      jsonAnswer(400, {
        ...emptyExport,
        rescue: [{ rule: 'heading', cards: 2 }],
      }),
    ]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    await submitFiles(container, ['notes.html']);
    await screen.findByRole('button', {
      name: 'Make 2 cards from the headings',
    });
    setUserLocals(otherPassHolder);
    rerenderWithAi(false);

    const shown = screen.getByText(OTHER_ACCOUNT_LINE, { selector: 'p' });
    expect(shown).not.toHaveAttribute('role');
    expect(shown).not.toHaveAttribute('aria-live');
    expect(
      shown.closest('[role="status"], [role="alert"], [aria-live]')
    ).toBeNull();
  });

  it.each([
    [
      'no cards',
      jsonAnswer(
        400,
        { ...emptyExport, rescue: [{ rule: 'heading', cards: 2 }] },
        sentBy('9')
      ),
      ['notes.html'],
      'Conversion finished, but no cards were found.',
    ],
  ] as Array<[string, UploadAnswer, string[], string]>)(
    'announces %s that arrives under another session, then the line once',
    async (_what, answer, files, status) => {
      stubServer([answer]);
      const { container } = renderFormKeepingCache(false);
      await submitFiles(container, files);

      await screen.findByText(OTHER_ACCOUNT_LINE, { selector: 'p' });
      expect(liveRegion(container)).toBe(`${status} ${OTHER_ACCOUNT_LINE}`);
    }
  );

  it("clears an unknown sender's save, sends nothing, and says the page is signed in now when Continue is clicked after a sign-in", async () => {
    await saveInterruptedUpload({ ownerId: null, ownerUnknown: true });
    setUserLocals(signedOut);
    const fetchMock = stubServer([deckResponse(9)]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    const resume = await screen.findByRole('button', { name: 'Continue' });

    setUserLocals(freeSignedIn);
    rerenderWithAi(false);
    fireEvent.click(resume);

    expect(
      await screen.findByText(SIGNED_IN_LINE, { selector: 'p' })
    ).toBeInTheDocument();
    expect(liveRegion(container)).toBe(SIGNED_IN_LINE);
    expect(await getPendingUploadStore().load()).toBeNull();
    expect(screen.queryByText(SENDER_UNKNOWN, { selector: 'p' })).toBeNull();
    expect(callsTo(fetchMock, '/api/upload/file')).toEqual([]);
  });

  it('tells the page the zone is busy while it offers to continue an interrupted upload', async () => {
    await saveInterruptedUpload({ ownerId: null, ownerUnknown: true });
    setUserLocals(signedOut);
    stubServer([new Promise<never>(() => {})]);
    renderFormKeepingCache(false);

    await screen.findByRole('button', { name: 'Continue' });

    await waitFor(() => expect(readUploadZoneActivity()).toBe('busy'));
  });

  it('drops the closing line once a new file goes out', async () => {
    await saveInterruptedUpload({ ownerId: null, ownerUnknown: true });
    setUserLocals(signedOut);
    stubServer([new Promise<never>(() => {})]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    const resume = await screen.findByRole('button', { name: 'Continue' });
    setUserLocals(freeSignedIn);
    rerenderWithAi(false);
    fireEvent.click(resume);
    await screen.findByText(SIGNED_IN_LINE, { selector: 'p' });

    await submitFiles(container, ['lecture.pdf']);

    expect(screen.queryByText(SIGNED_IN_LINE, { selector: 'p' })).toBeNull();
  });

  it('says the page is signed out now when Continue is clicked after the session ended, beside the last deck still on offer', async () => {
    await saveInterruptedUpload({ ownerId: 7 });
    await keepLastDeck({
      recoveryToken: '0b6f2c1e-3a4d-4e5f-8a9b-1c2d3e4f5a6b',
      deckName: 'Biology.apkg',
    });
    const fetchMock = stubServer([deckResponse(9)]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    const resume = await screen.findByRole('button', { name: 'Continue' });

    setUserLocals(signedOut);
    rerenderWithAi(false);
    fireEvent.click(resume);

    const closing = await screen.findByText(SIGNED_OUT_LINE, { selector: 'p' });
    const lastDeck = await screen.findByText(/Your last deck,/);
    expect(liveRegion(container)).toBe(SIGNED_OUT_LINE);
    expect(
      lastDeck.compareDocumentPosition(closing) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(
      screen.getAllByText(SIGNED_OUT_LINE, { selector: 'p' })
    ).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/login?redirect=/upload'
    );
    expect(await getPendingUploadStore().load()).toMatchObject({ ownerId: 7 });
    expect(callsTo(fetchMock, '/api/upload/file')).toEqual([]);
  });

  it('hides the closing line while the upload lock shows', async () => {
    await saveInterruptedUpload({ ownerId: 7 });
    stubServer([deckResponse(9)]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    const resume = await screen.findByRole('button', { name: 'Continue' });
    setUserLocals(otherPassHolder);
    rerenderWithAi(false);
    fireEvent.click(resume);
    await screen.findByText(OTHER_ACCOUNT_LINE, { selector: 'p' });

    mockUseCardUsage.mockReturnValue({
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    } as unknown as ReturnType<typeof useCardUsage>);
    setUserLocals(freeSignedIn);
    rerenderWithAi(false);

    expect(
      screen.queryByText(OTHER_ACCOUNT_LINE, { selector: 'p' })
    ).toBeNull();
    expect(liveRegion(container)).toBe('');
  });

  it("says another account is signed in now when Continue is clicked on a save another account's page left", async () => {
    await saveInterruptedUpload({ ownerId: 7 });
    const fetchMock = stubServer([deckResponse(9)]);
    const { container, rerenderWithAi } = renderFormKeepingCache(false);
    const resume = await screen.findByRole('button', { name: 'Continue' });

    setUserLocals(otherPassHolder);
    rerenderWithAi(false);
    fireEvent.click(resume);

    expect(
      await screen.findByText(OTHER_ACCOUNT_LINE, { selector: 'p' })
    ).toBeInTheDocument();
    expect(liveRegion(container)).toBe(OTHER_ACCOUNT_LINE);
    expect(callsTo(fetchMock, '/api/upload/file')).toEqual([]);
  });

  // Headers trims what it is given, so the value goes out as written.
  function namedAsWritten(answer: ReturnType<typeof jsonAnswer>, raw: string) {
    const read = answer.headers.get.bind(answer.headers);
    answer.headers.get = (name: string) =>
      name.toLowerCase() === 'x-upload-owner' ? raw : read(name);
    return answer;
  }

  it.each(['', ' 42 ', '0x2A', '1e3', '-7', '7.0', '9007199254740993'])(
    'holds a resend when the server names the session as "%s", as for no answer at all',
    async (raw) => {
      accountReadFailed(passHolder);
      const fetchMock = stubServer([
        namedAsWritten(
          jsonAnswer(400, {
            ...emptyExport,
            rescue: [{ rule: 'heading', cards: 2 }],
          }),
          raw
        ),
        deckResponse(2),
      ]);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      );
      await submitFiles(container, ['notes.html']);

      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Make 2 cards from the headings',
        })
      );

      expect(
        await screen.findByText(SENDER_UNKNOWN, { selector: 'p' })
      ).toBeInTheDocument();
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
    }
  );

  it('never shows the closing line on a sample page, which offers no Continue', async () => {
    await saveInterruptedUpload({ ownerId: 7 });
    stubServer([deckResponse(9)]);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const tree = () => (
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <UploadForm setErrorMessage={vi.fn()} aiOn={false} sample />
        </QueryClientProvider>
      </MemoryRouter>
    );
    const view = render(tree());
    await settle();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();

    for (const next of [otherPassHolder, signedOut, freeSignedIn]) {
      setUserLocals(next);
      view.rerender(tree());
      await settle();
      for (const line of [
        OTHER_ACCOUNT_LINE,
        SIGNED_OUT_LINE,
        SIGNED_IN_LINE,
      ]) {
        expect(screen.queryByText(line, { selector: 'p' })).toBeNull();
      }
    }
  });

  it.each([
    ['the upload page', false],
    ['a sample page', true],
  ])(
    'sends a password unlock once when Enter and a click land together on %s',
    async (_page, sample) => {
      const fetchMock = stubLockedPdfServer(5);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} sample={sample} />
      );
      await submitFiles(container, ['locked.pdf']);
      const password = await screen.findByLabelText('PDF password');
      fireEvent.change(password, { target: { value: 'open-sesame' } });

      await act(async () => {
        fireEvent.keyDown(password, { key: 'Enter' });
        fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
      });

      await settle();
      expect(
        callsTo(fetchMock, '/api/upload/retry-with-credential')
      ).toHaveLength(1);
    }
  );

  const emptyWithRescue = (owner: string) =>
    jsonAnswer(
      400,
      { ...emptyExport, rescue: [{ rule: 'heading', cards: 2 }] },
      sentBy(owner)
    );

  function renderHandoff() {
    return render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/upload',
            state: {
              handoffFile: new File(['# notes'], 'notes.zip', {
                type: 'application/zip',
              }),
            },
          },
        ]}
      >
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
        </QueryClientProvider>
      </MemoryRouter>
    );
  }

  function dropNotesFolder(container: HTMLElement) {
    class FakeDataTransfer {
      files: File[] = [];
      items = { add: (file: File) => this.files.push(file) };
    }
    vi.stubGlobal('DataTransfer', FakeDataTransfer);
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [],
      writable: true,
      configurable: true,
    });
    input.removeAttribute('required');
    const page = {
      isFile: true,
      isDirectory: false,
      name: 'notes.html',
      fullPath: '/notes/notes.html',
      file: (resolve: (file: File) => void) =>
        resolve(new File(['<html><body>Krebs</body></html>'], 'notes.html')),
    };
    const folder = {
      isFile: false,
      isDirectory: true,
      name: 'notes',
      fullPath: '/notes',
      createReader: () => {
        const batches: unknown[][] = [[page], []];
        return {
          readEntries: (resolve: (batch: unknown[]) => void) => {
            resolve(batches.shift() ?? []);
          },
        };
      },
    };
    dropOnPage({ items: [{ webkitGetAsEntry: () => folder }], files: [] });
  }

  const EMPTY_STATUS = 'Conversion finished, but no cards were found.';
  const JA_EMPTY_STATUS =
    '変換は完了しましたが、カードは見つかりませんでした。';
  const JA_OTHER_ACCOUNT_LINE =
    '今は別のアカウントでログインしています。そのアカウントで変換するには、ファイルをもう一度選んでください。';

  async function expectSwitchLineInEnglishThenJapanese(container: HTMLElement) {
    expect(
      await screen.findByText(OTHER_ACCOUNT_LINE, { selector: 'p' })
    ).toBeVisible();
    expect(liveRegion(container)).toBe(`${EMPTY_STATUS} ${OTHER_ACCOUNT_LINE}`);
    try {
      await act(async () => {
        await i18n.changeLanguage('ja');
      });
      expect(
        screen.getByText(JA_OTHER_ACCOUNT_LINE, { selector: 'p' })
      ).toBeVisible();
      expect(liveRegion(container)).toBe(
        `${JA_EMPTY_STATUS}${JA_OTHER_ACCOUNT_LINE}`
      );
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  }

  it('shows and announces the switch line, in English and Japanese, when a file handed over from Print or CSV comes back under another session', async () => {
    stubServer([emptyWithRescue('9')]);
    const { container } = renderHandoff();

    await expectSwitchLineInEnglishThenJapanese(container);
  });

  it('shows and announces the switch line, in English and Japanese, when a dropped folder comes back under another session', async () => {
    stubServer([emptyWithRescue('9')]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    dropNotesFolder(container);

    await expectSwitchLineInEnglishThenJapanese(container);
  });

  it('reads an out-of-range session as unknown for a file handed over from Print or CSV, and holds its resend', async () => {
    accountReadFailed(passHolder);
    const fetchMock = stubServer([
      emptyWithRescue('9007199254740993'),
      deckResponse(2),
    ]);
    renderHandoff();

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Make 2 cards from the headings',
      })
    );

    expect(
      await screen.findByText(SENDER_UNKNOWN, { selector: 'p' })
    ).toBeInTheDocument();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
  });

  it('reads an out-of-range session as unknown for a dropped folder, and holds its resend', async () => {
    accountReadFailed(passHolder);
    const fetchMock = stubServer([
      emptyWithRescue('9007199254740993'),
      deckResponse(2),
    ]);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    dropNotesFolder(container);

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Make 2 cards from the headings',
      })
    );

    expect(
      await screen.findByText(SENDER_UNKNOWN, { selector: 'p' })
    ).toBeInTheDocument();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
  });

  describe('making the same deck again with the free AI gift', () => {
    const REDO_LINE =
      'AI can write this deck from the same file, free with your gift credits.';
    const activeGift = {
      state: 'claimed',
      credits: 100,
      hasCredits: true,
      expiresAt: '2099-11-27T12:00:00.000Z',
      firstUsed: true,
      validDays: 7,
      endsAt: '2099-12-04T22:00:00.000Z',
      feedbackDue: false,
      inUse: false,
      claudeDefaultForPdf: true,
      aiBudgetAvailable: true,
      nextUploadUsesCredits: true,
      switchOnByDefault: true,
    };
    const eligibleDeck = (cards: number) =>
      deckResponse(cards, { 'X-Claude-Eligible': '1' });
    const cardsLeft = (left: number) => ({
      cards_used: 100 - left,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });

    function renderWithHeaderGift(gift: unknown, aiOn = false) {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      queryClient.setQueryData([...AI_GIFT_QUERY_KEY, true], gift);
      const tree = () => (
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <UploadForm setErrorMessage={vi.fn()} aiOn={aiOn} />
          </QueryClientProvider>
        </MemoryRouter>
      );
      const view = render(tree());
      return {
        ...view,
        queryClient,
        renderAgain: () => view.rerender(tree()),
      };
    }

    const otherFreeAccount = {
      user: { id: 12, email: 'other@example.com' },
      locals: { owner: 12, patreon: false, subscriber: false },
      features: {},
    } as unknown as ReturnType<typeof useUserLocals>['data'];

    beforeEach(() => {
      setUserLocals(freeSignedIn);
      mockUseCardUsage.mockReturnValue(cardsLeft(90));
    });

    const openGift = {
      state: 'open',
      credits: 100,
      hasCredits: true,
      validDays: 7,
      endsAt: '2099-12-04T22:00:00.000Z',
      feedbackDue: false,
      claudeDefaultForPdf: true,
      aiBudgetAvailable: true,
      nextUploadUsesCredits: true,
      switchOnByDefault: true,
    };

    it.each([
      ['a free account with no grant while the gift is open', openGift, false],
      [
        'a free account with no grant while the gift is open, pass-first arm',
        openGift,
        true,
      ],
      ['a gift holder with credits', activeGift, false],
      ['a gift holder with credits, pass-first arm', activeGift, true],
      [
        'a gift holder whose next upload the gift cannot pay',
        { ...activeGift, nextUploadUsesCredits: false },
        false,
      ],
      [
        'a free account with no gift offer',
        { state: 'closed', feedbackDue: false },
        false,
      ],
    ])(
      'keeps the limit wall for %s at 100 of 100, tracking the preemptive view and telling the page the zone is locked',
      (_case, gift, passFirst) => {
        vi.mocked(track).mockClear();
        setUserLocals({
          ...freeSignedIn,
          features: { limitWallPassFirst: passFirst },
        } as unknown as ReturnType<typeof useUserLocals>['data']);
        mockUseCardUsage.mockReturnValue(cardsLeft(0));
        const { container } = renderWithHeaderGift(gift);

        expect(
          screen.getByText("You've used all 100 cards this month")
        ).toBeInTheDocument();
        expect(
          (container.querySelector('#pakker') as HTMLInputElement | null)
            ?.disabled
        ).toBe(true);
        expect(eventsNamed('paywall_shown')).toEqual([
          [
            'paywall_shown',
            { surface: 'upload_limit_wall', variant: 'preemptive' },
          ],
        ]);
        expect(readUploadZoneActivity()).toBe('locked');
      }
    );

    it('puts the gift redo above Make another deck', async () => {
      stubServer([eligibleDeck(64)]);
      const { container } = renderWithHeaderGift(activeGift);
      await submitFiles(container, ['notes.pdf']);

      const redo = await screen.findByRole('button', {
        name: 'Make it with AI',
      });
      const makeAnother = screen.getByRole('button', {
        name: 'Make another deck',
      });
      expect(
        redo.compareDocumentPosition(makeAnother) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });

    it('offers a free account holding unused gift credits one action that sends the same file with AI on', async () => {
      stubLeavingPage();
      const fetchMock = stubServer([eligibleDeck(64), asyncJobAccepted]);
      const { container } = renderWithHeaderGift(activeGift);
      await submitFiles(container, ['notes.pdf']);

      expect(await screen.findByText(REDO_LINE)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Make it with AI' }));

      await waitFor(() =>
        expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2)
      );
      const first = callsTo(fetchMock, '/api/upload/file')[0][1]
        .body as FormData;
      const resent = callsTo(fetchMock, '/api/upload/file')[1][1]
        .body as FormData;
      expect(first.getAll('claude-ai-flashcards')).toEqual(['false']);
      expect(resent.getAll('claude-ai-flashcards')).toEqual(['true']);
      expect(resent.get('ai-gift-switch')).toBe('true');
      expect(first.get('ai-gift-switch')).toBeNull();
      expect((resent.get('pakker') as File).name).toBe('notes.pdf');
      expect(eventsNamed('ai_gift_redo_shown')).toEqual([
        ['ai_gift_redo_shown'],
      ]);
      expect(eventsNamed('ai_gift_redo_clicked')).toEqual([
        ['ai_gift_redo_clicked'],
      ]);
    });

    it.each([
      ['no gift', { state: 'closed', feedbackDue: false }, false],
      [
        'an expired gift',
        {
          ...activeGift,
          expiresAt: '2000-01-01T00:00:00.000Z',
          hasCredits: false,
          nextUploadUsesCredits: false,
        },
        false,
      ],
      [
        'a spent gift',
        {
          ...activeGift,
          credits: 0,
          hasCredits: false,
          nextUploadUsesCredits: false,
        },
        false,
      ],
      [
        'a gift conversion in flight',
        { ...activeGift, inUse: true, nextUploadUsesCredits: false },
        false,
      ],
      ['a conversion that already used Claude', activeGift, true],
    ])('offers nothing with %s', async (_name, gift, aiOn) => {
      const fetchMock = stubServer([eligibleDeck(64)]);
      const { container } = renderWithHeaderGift(gift, aiOn);
      await submitFiles(container, ['notes.pdf']);

      expect(
        (await screen.findAllByText('Your deck is ready: 64 cards.')).length
      ).toBeGreaterThan(0);
      await settle();
      expect(callsTo(fetchMock, '/api/ai/gift')).toEqual([]);
      expect(screen.queryByText(REDO_LINE)).toBeNull();
      expect(eventsNamed('ai_gift_redo_shown')).toEqual([]);
    });

    it('offers nothing to a paying account, whose plan credits would pay first', async () => {
      setUserLocals(passHolder);
      stubServer([eligibleDeck(64)]);
      const { container } = renderWithHeaderGift(activeGift);
      await submitFiles(container, ['notes.pdf']);

      await screen.findAllByText('Your deck is ready: 64 cards.');
      await settle();
      expect(screen.queryByText(REDO_LINE)).toBeNull();
    });

    it('puts the sign-in changed line in its place when another account signs in', async () => {
      stubServer([eligibleDeck(64)]);
      const { container, renderAgain } = renderWithHeaderGift(activeGift);
      await submitFiles(container, ['notes.pdf']);
      expect(await screen.findByText(REDO_LINE)).toBeInTheDocument();

      setUserLocals(otherFreeAccount);
      renderAgain();

      expect(screen.queryByText(REDO_LINE)).toBeNull();
      expect(
        screen.getByText(OTHER_ACCOUNT_LINE, { selector: 'p' })
      ).toBeInTheDocument();
    });

    function renderGiftOn(
      props: { aiOn?: boolean; sample?: boolean },
      gift: unknown = activeGift
    ) {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      queryClient.setQueryData([...AI_GIFT_QUERY_KEY, true], gift);
      return render(
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <UploadForm setErrorMessage={vi.fn()} {...props} />
          </QueryClientProvider>
        </MemoryRouter>
      );
    }

    it.each([
      ['/upload', { aiOn: false }],
      ['a sample page (/, /ai-flashcard-generator)', { sample: true }],
      ['the answers page (no aiOn)', {}],
    ] as Array<[string, { aiOn?: boolean; sample?: boolean }]>)(
      'shows and announces the switch line on %s when a deck the gift could make again arrives under another session',
      async (_page, props) => {
        stubServer([
          deckResponse(2, { 'X-Claude-Eligible': '1', ...sentBy('9') }),
        ]);
        const { container } = renderGiftOn(props);
        await submitFiles(container, ['notes.pdf']);

        expect(
          await screen.findByText(OTHER_ACCOUNT_LINE, { selector: 'p' })
        ).toBeVisible();
        expect(liveRegion(container)).toBe(
          `Your deck is ready: 2 cards. ${OTHER_ACCOUNT_LINE}`
        );
        expect(screen.queryByText(REDO_LINE)).toBeNull();
      }
    );

    it('announces the switch line after the deck-ready status once another account signs in on the deck-ready screen', async () => {
      stubServer([eligibleDeck(64)]);
      const { container, renderAgain } = renderWithHeaderGift(activeGift);
      await submitFiles(container, ['notes.pdf']);
      expect(await screen.findByText(REDO_LINE)).toBeInTheDocument();

      setUserLocals(otherFreeAccount);
      renderAgain();

      expect(liveRegion(container)).toBe(
        `Your deck is ready: 64 cards. ${OTHER_ACCOUNT_LINE}`
      );
      const shown = screen.getByText(OTHER_ACCOUNT_LINE, { selector: 'p' });
      expect(
        shown.closest('[role="status"], [role="alert"], [aria-live]')
      ).toBeNull();
    });

    it.each(interruptedResendCases)(
      'runs an interrupted gift remake once after a reload, with the browser clock %s, when %s',
      async (_clock, _outcome, browserAhead, claudeDeckMade) => {
        stubLeavingPage();
        const serverNow = Date.now() - browserAhead;
        const fetchMock = stubServer([
          deckResponse(64, {
            'X-Claude-Eligible': '1',
            ...serverDate(serverNow),
          }),
          new Promise<never>(() => {}),
          asyncJobAccepted,
        ]);
        const first = renderWithHeaderGift(activeGift);
        await submitFiles(first.container, ['notes.pdf']);
        fireEvent.click(
          await screen.findByRole('button', { name: 'Make it with AI' })
        );
        await waitFor(() =>
          expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2)
        );
        first.unmount();
        myDecks([
          { key: 'notes-first', filename: 'notes', createdAt: serverNow - 400 },
          ...(claudeDeckMade
            ? [
                {
                  key: 'notes-claude',
                  filename: 'notes',
                  createdAt: serverNow + 40_000,
                },
              ]
            : []),
        ]);

        renderWithHeaderGift(activeGift);

        await expectOneClaudeRun(fetchMock, claudeDeckMade);
      }
    );

    it('gives a thin deck the redo line, and still says why the deck is thin', async () => {
      setUserLocals(freeSignedIn);
      stubServer([eligibleDeck(2)]);
      const { container } = renderWithHeaderGift(activeGift);
      await submitFiles(container, ['notes.pdf']);

      expect(await screen.findByText(REDO_LINE)).toBeInTheDocument();
      expect(
        screen.getByText('Only 2 cards came from this file.')
      ).toBeInTheDocument();
      expect(screen.queryByText(/on a paid plan/)).toBeNull();
    });

    it('offers nothing for a Dropbox file, whose bytes never reach the browser to send again', async () => {
      const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
      process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
      (window as unknown as { Dropbox?: unknown }).Dropbox = {
        choose: ({ success }: { success: (files: unknown[]) => void }) => {
          success([
            {
              id: 'id:9',
              name: 'lecture.pdf',
              bytes: 100,
              icon: 'page',
              isDir: false,
              link: 'https://dl.dropboxusercontent.com/x/lecture.pdf',
              linkType: 'direct',
            },
          ]);
        },
      };
      try {
        const fetchMock = stubServer([eligibleDeck(64)]);
        const { container } = renderWithHeaderGift(activeGift);
        const dropbox = container.querySelector(
          'button[aria-label="Choose from Dropbox"]'
        ) as HTMLButtonElement;
        await act(async () => {
          dropbox.click();
        });

        await waitFor(() =>
          expect(callsTo(fetchMock, '/api/upload/dropbox')).toHaveLength(1)
        );
        await screen.findAllByText('Your deck is ready: 64 cards.');
        await settle();
        expect(screen.queryByText(REDO_LINE)).toBeNull();
      } finally {
        delete (window as unknown as { Dropbox?: unknown }).Dropbox;
        process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
      }
    });

    it('leaves the empty-deck rescue as it was for a free account with no gift', async () => {
      stubServer([jsonAnswer(400, emptyExport)]);
      const { container } = renderWithHeaderGift({
        state: 'closed',
        feedbackDue: false,
      });
      await submitFiles(container, ['notes.html']);

      expect(
        await screen.findByRole('link', {
          name: 'Get AI cards with a paid plan',
        })
      ).toHaveAttribute('href', '/pricing/');
      expect(screen.queryByText(REDO_LINE)).toBeNull();
      expect(eventsNamed('upload_ai_rescue_shown')).toEqual([
        ['upload_ai_rescue_shown', { state: 'free' }],
      ]);
    });

    it('offers no remake when the month’s card counts failed to load', async () => {
      mockUseCardUsage.mockReturnValue(cardsLeft(100));
      stubServer([eligibleDeck(64)]);
      const { container } = renderWithHeaderGift({
        ...activeGift,
        claudeDefaultForPdf: null,
        aiBudgetAvailable: null,
        nextUploadUsesCredits: null,
      });
      await submitFiles(container, ['notes.pdf']);

      await screen.findAllByText('Your deck is ready: 64 cards.');
      await settle();
      expect(screen.queryByText(REDO_LINE)).toBeNull();
      expect(eventsNamed('ai_gift_redo_shown')).toEqual([]);
    });

    it('shows an account with no gift the thin-deck notice and no redo line', async () => {
      setUserLocals(freeSignedIn);
      stubServer([eligibleDeck(2)]);
      const { container } = renderWithHeaderGift({
        state: 'closed',
        feedbackDue: false,
      });
      await submitFiles(container, ['notes.pdf']);

      expect(
        await screen.findByText(
          'Only 2 cards came from this file. AI can write more cards from it on a paid plan.'
        )
      ).toBeInTheDocument();
      expect(screen.queryByText(REDO_LINE)).toBeNull();
    });

    it('offers no remake for a file Claude never converts, like an XML export', async () => {
      stubServer([deckResponse(64)]);
      const { container } = renderWithHeaderGift(activeGift);
      await submitFiles(container, ['export.xml']);

      await screen.findAllByText('Your deck is ready: 64 cards.');
      await settle();
      expect(screen.queryByText(REDO_LINE)).toBeNull();
    });

    it('offers nothing when the next upload cannot run on the gift', async () => {
      stubServer([eligibleDeck(64)]);
      const { container } = renderWithHeaderGift({
        ...activeGift,
        claudeDefaultForPdf: false,
        aiBudgetAvailable: true,
        nextUploadUsesCredits: false,
      });
      await submitFiles(container, ['notes.pdf']);

      await screen.findAllByText('Your deck is ready: 64 cards.');
      await settle();
      expect(screen.queryByText(REDO_LINE)).toBeNull();
    });
  });

  describe('the monthly limit wall for an account with no plan and bought credits', () => {
    const boughtCredits = (payUploads: boolean) => ({
      credits: 250,
      used: 0,
      allowance: 0,
      usable: false,
      boughtCreditsPayUploads: payUploads,
      windowEnd: '2099-02-18T00:00:00.000Z',
      resets: 'pass',
    });

    function renderWithCredits(credits: unknown, aiOn: boolean) {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      queryClient.setQueryData([...AI_CREDITS_QUERY_KEY, 8], credits);
      return render(
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <UploadForm setErrorMessage={vi.fn()} aiOn={aiOn} />
          </QueryClientProvider>
        </MemoryRouter>
      );
    }

    beforeEach(() => {
      vi.mocked(track).mockClear();
      setUserLocals(freeSignedIn);
      mockUseCardUsage.mockReturnValue({
        cards_used: 100,
        cards_limit: 100,
        unlimited: false,
        loading: false,
      });
    });

    it('steps aside in the Claude mode while the credits pay, still recording the preemptive view', () => {
      const { container } = renderWithCredits(boughtCredits(true), true);

      expect(
        screen.queryByText("You've used all 100 cards this month")
      ).toBeNull();
      expect(
        (container.querySelector('#pakker') as HTMLInputElement | null)
          ?.disabled
      ).toBe(false);
      expect(eventsNamed('paywall_shown')).toEqual([
        [
          'paywall_shown',
          { surface: 'upload_limit_wall', variant: 'preemptive' },
        ],
      ]);
    });

    it.each([
      ['with AI off', boughtCredits(true), false],
      ['once the credits no longer pay', boughtCredits(false), true],
    ])('keeps the wall %s, as for any free account', (_case, credits, aiOn) => {
      const { container } = renderWithCredits(credits, aiOn);

      expect(
        screen.getByText("You've used all 100 cards this month")
      ).toBeInTheDocument();
      expect(
        (container.querySelector('#pakker') as HTMLInputElement | null)
          ?.disabled
      ).toBe(true);
      expect(eventsNamed('paywall_shown')).toHaveLength(1);
    });
  });
});

describe('UploadForm try-a-sample', () => {
  const SAMPLE_OPTIONS_NOTE =
    'This sample turns on 3 card options: Treat bold text as input, Multiple choice questions (MCQ), and Overlapping cloze. Turn them on in Card options for your own files.';

  const anonymousData = {
    user: null,
    locals: { owner: 0, patreon: false, subscriber: false },
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  function setUserLocals(data: ReturnType<typeof useUserLocals>['data']) {
    mockUseUserLocals.mockReturnValue({
      data,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    });
  }

  function stubSampleSuccess() {
    const fetchMock = vi.fn().mockResolvedValue({
      redirected: false,
      status: 200,
      headers: new Headers({
        'Content-Type': 'application/apkg',
        'Content-Disposition': 'attachment; filename="Sample deck.apkg"',
        'X-Card-Count': '8',
      }),
      blob: () => Promise.resolve(new Blob(['fake'])),
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  beforeEach(() => {
    vi.mocked(track).mockClear();
    mockUseCardUsage.mockReturnValue(null);
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
      getUploads: vi.fn().mockResolvedValue([]),
      getHeldDeck: vi.fn().mockResolvedValue(null),
    } as unknown as ReturnType<typeof get2ankiApi>);
  });

  afterEach(() => {
    setUserLocals(undefined);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shows the sample control only when the sample prop is set', () => {
    const withoutSample = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    expect(
      withoutSample.queryByRole('button', { name: 'Try a sample' })
    ).toBeNull();
    withoutSample.unmount();

    const withSample = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} sample />
    );
    expect(
      withSample.getByRole('button', { name: 'Try a sample' })
    ).toBeInTheDocument();
  });

  it('posts to /api/upload/sample and fires sample_conversion_started', async () => {
    const fetchMock = stubSampleSuccess();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} sample />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try a sample' }));
    });

    expect(
      fetchMock.mock.calls.find((call) => call[0] === '/api/upload/sample')
    ).toBeDefined();
    const sampleCall = fetchMock.mock.calls.find(
      (call) => call[0] === '/api/upload/sample'
    )!;
    expect(sampleCall[1]).toEqual(expect.objectContaining({ method: 'post' }));
    expect(vi.mocked(track)).toHaveBeenCalledWith('sample_conversion_started');
  });

  it('shows the sample note and a convert-your-own reset on success', async () => {
    stubSampleSuccess();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} sample />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try a sample' }));
    });

    await screen.findByText(
      'This is a sample deck. Convert your own file next.'
    );
    expect(
      screen.getByRole('button', { name: 'Convert your own file' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Make another deck' })
    ).toBeNull();
  });

  const accounts: Array<
    [account: string, data: ReturnType<typeof useUserLocals>['data']]
  > = [
    ['a signed-out visitor', anonymousData],
    [
      'a signed-in free user',
      {
        user: { id: 8, email: 'free@example.com' },
        locals: { owner: 8, patreon: false, subscriber: false },
        features: {},
      } as unknown as ReturnType<typeof useUserLocals>['data'],
    ],
    [
      'a paying subscriber',
      {
        user: { id: 3, email: 'paying@example.com' },
        locals: {
          owner: 3,
          patreon: false,
          subscriber: true,
          subscriptionInfo: { active: true, email: '', linked_email: '' },
        },
        features: {},
      } as unknown as ReturnType<typeof useUserLocals>['data'],
    ],
    [
      'a pass holder',
      {
        user: { id: 7, email: 'learner@example.com' },
        locals: {
          owner: 7,
          patreon: false,
          subscriber: true,
          passKind: '120d',
          planSource: null,
        },
        features: {},
      } as unknown as ReturnType<typeof useUserLocals>['data'],
    ],
  ];

  async function submitRealUpload(container: HTMLElement) {
    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(fileInput, 'files', {
      value: [new File(['x'], 'my-notes.zip')],
      configurable: true,
    });
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
  }

  it.each(accounts)(
    'tells %s which card options the sample turns on',
    async (_account, data) => {
      setUserLocals(data);
      stubSampleSuccess();

      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} sample />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Try a sample' }));
      });

      expect(await screen.findByText(SAMPLE_OPTIONS_NOTE)).toBeInTheDocument();
    }
  );

  it.each(accounts)(
    'leaves out the card options line after a real upload by %s',
    async (_account, data) => {
      setUserLocals(data);
      stubSampleSuccess();

      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} sample />
      );
      await submitRealUpload(container);

      expect(
        await screen.findByRole('button', { name: 'Download deck' })
      ).toBeInTheDocument();
      expect(screen.queryByText(SAMPLE_OPTIONS_NOTE)).toBeNull();
    }
  );

  it.each(accounts)(
    'drops the card options line when %s converts a real file after the sample',
    async (_account, data) => {
      setUserLocals(data);
      stubSampleSuccess();

      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} sample />
      );
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Try a sample' }));
      });
      await screen.findByText(SAMPLE_OPTIONS_NOTE);

      await submitRealUpload(container);

      await waitFor(() =>
        expect(screen.queryByText(SAMPLE_OPTIONS_NOTE)).toBeNull()
      );
      expect(
        screen.getByRole('button', { name: 'Download deck' })
      ).toBeInTheDocument();
    }
  );

  it('leaves Convert your own file as the main action on a sample and downloads again without a second count', async () => {
    stubSampleSuccess();
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} sample />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try a sample' }));
    });

    const again = await screen.findByRole('button', { name: 'Download deck' });
    expect(again).toHaveClass(formStyles.secondaryButton);
    expect(
      screen.getByRole('button', { name: 'Convert your own file' })
    ).toHaveClass(formStyles.primaryButton);
    fireEvent.click(again);

    expect(anchorClick).toHaveBeenCalledTimes(2);
    expect(
      vi
        .mocked(track)
        .mock.calls.filter(([name]) => name === 'sample_deck_downloaded')
    ).toHaveLength(1);
  });

  it('records sample_deck_downloaded, not the funnel deck_downloaded, on a sample', async () => {
    const gtag = vi.fn();
    (globalThis as { gtag?: unknown }).gtag = gtag;
    stubSampleSuccess();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} sample />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try a sample' }));
    });

    await screen.findByText(
      'This is a sample deck. Convert your own file next.'
    );
    expect(vi.mocked(track)).toHaveBeenCalledWith('sample_deck_downloaded');
    expect(vi.mocked(track)).not.toHaveBeenCalledWith(
      'deck_downloaded',
      expect.anything()
    );
    expect(vi.mocked(track)).not.toHaveBeenCalledWith('deck_downloaded');
    expect(gtag).not.toHaveBeenCalledWith('event', 'deck_downloaded');
    delete (globalThis as { gtag?: unknown }).gtag;
  });

  it('suppresses the create-account notice for an anonymous sample run', async () => {
    setUserLocals(anonymousData);
    stubSampleSuccess();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} sample />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try a sample' }));
    });

    await screen.findByText(
      'This is a sample deck. Convert your own file next.'
    );
    expect(vi.mocked(track)).not.toHaveBeenCalledWith(
      'account_offer_shown',
      expect.anything()
    );
  });

  it('does not leak the sample state into a following real upload', async () => {
    setUserLocals(anonymousData);
    stubSampleSuccess();

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} sample />
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try a sample' }));
    });
    await screen.findByText(
      'This is a sample deck. Convert your own file next.'
    );

    vi.mocked(track).mockClear();

    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(fileInput, 'files', {
      value: [new File(['x'], 'my-notes.zip')],
      configurable: true,
    });
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    await waitFor(() =>
      expect(vi.mocked(track)).toHaveBeenCalledWith(
        'account_offer_shown',
        expect.anything()
      )
    );
    expect(
      screen.queryByText('This is a sample deck. Convert your own file next.')
    ).toBeNull();
    expect(screen.queryByText(SAMPLE_OPTIONS_NOTE)).toBeNull();
    expect(vi.mocked(track)).not.toHaveBeenCalledWith('sample_deck_downloaded');
    expect(vi.mocked(track)).not.toHaveBeenCalledWith(
      'sample_conversion_started'
    );
  });

  it('does not fire upload_cancelled when the page hides during a sample conversion', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => new Promise(() => {}))
    );

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} sample />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try a sample' }));
    });

    await act(async () => {
      globalThis.dispatchEvent(new Event('pagehide'));
    });

    expect(vi.mocked(track)).not.toHaveBeenCalledWith(
      'upload_cancelled',
      expect.anything()
    );
  });
});

describe('UploadForm monthly-limit partial offer', () => {
  function setUserLocals(data: ReturnType<typeof useUserLocals>['data']) {
    mockUseUserLocals.mockReturnValue({
      data,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    });
  }

  beforeEach(() => {
    vi.mocked(track).mockClear();
    mockUseCardUsage.mockReturnValue(null);
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
      getUploads: vi.fn().mockResolvedValue([]),
      getCheckoutPrices: vi.fn().mockResolvedValue(null),
      getHeldDeck: vi.fn().mockResolvedValue(null),
    } as unknown as ReturnType<typeof get2ankiApi>);
  });

  afterEach(() => {
    setUserLocals(undefined);
    vi.unstubAllGlobals();
  });

  async function uploadWithHeaders(headers: Record<string, string>) {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="deck.apkg"',
          ...headers,
        }),
        blob: () => Promise.resolve(new Blob(['fake'])),
      })
    );
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(fileInput, 'files', {
      value: [new File(['x'], 'notes.html')],
      configurable: true,
    });
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
    });
    await screen.findByRole('button', { name: 'Make another deck' });
  }

  it('tells a signed-in free user the deck was cut and offers the rest', async () => {
    setUserLocals({
      user: { id: 2, email: 'free@example.com' },
      locals: { owner: 2, patreon: false, subscriber: false },
    } as unknown as ReturnType<typeof useUserLocals>['data']);

    await uploadWithHeaders({
      'X-Card-Count': '42',
      'X-Cards-Held-Back': '300',
      'X-Held-For-Plan': '1',
    });

    expect(
      screen.getByText('This deck has 42 of 342 cards')
    ).toBeInTheDocument();
    expect(
      screen.getByText(/The other 300 are saved for 7 days/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Day Pass/ })
    ).toBeInTheDocument();
    expect(track).toHaveBeenCalledWith('monthly_partial_offer_shown', {
      cards_held_back: 300,
      saved: true,
    });
    expect(screen.queryByText('How was your experience?')).toBeNull();
  });

  it('shows no offer when nothing was held back', async () => {
    setUserLocals({
      user: { id: 2, email: 'free@example.com' },
      locals: { owner: 2, patreon: false, subscriber: false },
    } as unknown as ReturnType<typeof useUserLocals>['data']);

    await uploadWithHeaders({ 'X-Card-Count': '42' });

    expect(screen.queryByText(/This deck has 42 of/)).toBeNull();
    expect(screen.getByText('How was your experience?')).toBeInTheDocument();
    expect(track).not.toHaveBeenCalledWith(
      'monthly_partial_offer_shown',
      expect.anything()
    );
  });

  it('keeps no signed-out deck and shows no account notice for a signed-in upload, even with a stored pass', async () => {
    setUserLocals({
      user: { id: 2, email: 'free@example.com' },
      locals: { owner: 2, patreon: false, subscriber: false },
    } as unknown as ReturnType<typeof useUserLocals>['data']);
    installLastDeckStoreForTests(createMemoryLastDeckStore(), 'lasting');
    globalThis.localStorage.setItem('2anki_pass_token', 'cs_signed_in');
    document.cookie = 'anon_id=anon-signed-in';

    try {
      await uploadWithHeaders({ 'X-Card-Count': '42' });

      expect(screen.getByText('How was your experience?')).toBeInTheDocument();
      expect(
        screen.queryByText(
          'Sign up before you close this browser to add your latest deck to My decks'
        )
      ).toBeNull();
      expect(
        screen.queryByText('This deck lives only on this device')
      ).toBeNull();
      expect(await getLastDeckStore().load()).toBeNull();
    } finally {
      document.cookie = 'anon_id=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
      globalThis.localStorage.removeItem('2anki_pass_token');
    }
  });
});

describe('claiming a held deck after sign-in', () => {
  const signIn = () =>
    mockUseUserLocals.mockReturnValue({
      data: { user: { id: 42 }, locals: { owner: 42 } },
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);

  const mockClaim = (result: {
    status: number;
    error: { code: string; message: string; empty_reason?: string } | null;
  }) =>
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getUploads: vi.fn().mockResolvedValue([]),
      getHeldDeck: vi
        .fn()
        .mockResolvedValue({ cardCount: 21, cardsHeldBack: 13 }),
      claimHeldDeck: vi.fn().mockResolvedValue({
        downloadKey: null,
        cardCount: null,
        deckName: null,
        ...result,
      }),
    } as unknown as ReturnType<typeof get2ankiApi>);

  beforeEach(() => {
    mockReportClientError.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    [
      'with the usage the refusal carried',
      { cardsUsed: 100, limit: 100, resetOn: '2026-12-01T00:00:00.000Z' },
      '/limit?kind=card_count&used=100&limit=100&reset_on=2026-12-01T00%3A00%3A00.000Z',
    ],
    ['without usage on an older refusal', undefined, '/limit?kind=card_count'],
  ])(
    'leaves for the card limit wall %s when the month cannot take the deck',
    async (_label, monthlyLimit, wall) => {
      signIn();
      mockClaim({
        status: 409,
        error: null,
        ...(monthlyLimit == null ? {} : { monthlyLimit }),
      } as Parameters<typeof mockClaim>[0]);
      const locationStub = { href: '', origin: 'http://localhost' } as Location;
      vi.stubGlobal('location', locationStub);

      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

      await waitFor(() => expect(locationStub.href).toBe(wall));
    }
  );

  it('shows the empty-deck help when the owner conversion has no cards', async () => {
    signIn();
    mockClaim({
      status: 400,
      error: {
        code: 'empty_export',
        message: 'No cards found in your upload.',
        empty_reason: 'all_filtered',
      },
    });
    const setErrorMessage = vi.fn();

    renderUploadForm(<UploadForm setErrorMessage={setErrorMessage} />);

    expect(
      await screen.findByText(/A card filter removed every card/)
    ).toBeInTheDocument();
    expect(setErrorMessage).not.toHaveBeenCalled();
    expect(mockReportClientError).not.toHaveBeenCalled();
  });

  function mockPlanClaim(alsoClaimed?: number) {
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getUploads: vi.fn().mockResolvedValue([]),
      getHeldDeck: vi
        .fn()
        .mockResolvedValue({ cardCount: 0, cardsHeldBack: 40 }),
      claimHeldDeck: vi.fn().mockResolvedValue({
        status: 200,
        downloadKey: 'full-deck.apkg',
        cardCount: 40,
        deckName: 'notes',
        kind: 'plan',
        error: null,
        ...(alsoClaimed == null ? {} : { alsoClaimed }),
      }),
    } as unknown as ReturnType<typeof get2ankiApi>);
  }

  it.each([
    [
      'nested_too_deeply',
      'This file has too many blocks nested inside each other to convert. Move the most deeply nested blocks to the top level, then upload the file again.',
    ],
    [
      'too_large',
      'This file is too large to convert in one go. Split it into smaller files and convert each one separately.',
    ],
  ])(
    "shows the refusal's own advice when a claim answers %s",
    async (code, advice) => {
      signIn();
      mockGet2ankiApi.mockReturnValue({
        startPassCheckout: vi.fn(),
        getUploads: vi.fn().mockResolvedValue([]),
        getHeldDeck: vi
          .fn()
          .mockResolvedValue({ cardCount: 0, cardsHeldBack: 40 }),
        claimHeldDeck: vi.fn().mockResolvedValue({
          status: 400,
          downloadKey: null,
          cardCount: null,
          deckName: null,
          kind: null,
          error: { code, message: 'refused' },
        }),
      } as unknown as ReturnType<typeof get2ankiApi>);
      const setErrorMessage = vi.fn();

      renderUploadForm(<UploadForm setErrorMessage={setErrorMessage} />);

      expect(await screen.findByText(advice)).toBeInTheDocument();
      expect(setErrorMessage).not.toHaveBeenCalled();
    }
  );

  it.each([
    [1, '1 more deck is in My decks.'],
    [3, '3 more decks are in My decks.'],
  ])(
    'says %i other saved deck is in My decks after a plan claim',
    async (count, line) => {
      signIn();
      mockPlanClaim(count);

      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

      expect(
        await screen.findByText(
          "Your full deck is ready. It's in My decks too."
        )
      ).toBeInTheDocument();
      expect(screen.getByText(line)).toBeInTheDocument();
    }
  );

  it('adds no extra line to a sign-up claim', async () => {
    signIn();
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getUploads: vi.fn().mockResolvedValue([]),
      getHeldDeck: vi
        .fn()
        .mockResolvedValue({ cardCount: 21, cardsHeldBack: 0 }),
      claimHeldDeck: vi.fn().mockResolvedValue({
        status: 200,
        downloadKey: 'owner-key.apkg',
        cardCount: 21,
        deckName: 'notes',
        kind: 'signup',
        error: null,
        alsoClaimed: 2,
      }),
    } as unknown as ReturnType<typeof get2ankiApi>);

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    await waitFor(() =>
      expect(
        screen.getByRole('link', { name: /download/i })
      ).toBeInTheDocument()
    );
    expect(screen.queryByText(/more decks? (is|are) in My decks/)).toBeNull();
  });

  it('says how many answerless lines the claim left out', async () => {
    signIn();
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getUploads: vi.fn().mockResolvedValue([]),
      getHeldDeck: vi
        .fn()
        .mockResolvedValue({ cardCount: 21, cardsHeldBack: 0 }),
      claimHeldDeck: vi.fn().mockResolvedValue({
        status: 200,
        downloadKey: 'owner-key.apkg',
        cardCount: 21,
        deckName: 'notes',
        kind: 'signup',
        error: null,
        cardsLeftOut: 6,
      }),
    } as unknown as ReturnType<typeof get2ankiApi>);

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      await screen.findByText(
        /6 more lines were past the free limit and had no answer/
      )
    ).toBeInTheDocument();
  });

  const mockCutClaim = (claim: Record<string, unknown>) =>
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getCheckoutPrices: vi.fn().mockResolvedValue(null),
      getUploads: vi.fn().mockResolvedValue([]),
      getHeldDeck: vi
        .fn()
        .mockResolvedValue({ cardCount: 21, cardsHeldBack: 163 }),
      claimHeldDeck: vi.fn().mockResolvedValue({
        status: 200,
        downloadKey: 'owner-key.apkg',
        deckName: 'notes',
        kind: 'signup',
        error: null,
        ...claim,
      }),
    } as unknown as ReturnType<typeof get2ankiApi>);

  it('counts the answerless lines in the pass offer when the rest of a preview is saved', async () => {
    signIn();
    mockCutClaim({
      cardCount: 21,
      cardsHeldBack: 163,
      heldForPlan: true,
      cutAt: 'preview',
      cardsLeftOut: 4,
    });

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      await screen.findByText('188 cards ready, 21 shown')
    ).toBeInTheDocument();
    expect(
      screen.queryByText(
        /more lines were past the free limit and had no answer/
      )
    ).toBeNull();
  });

  it('says how many answerless lines a preview left out when nothing was saved', async () => {
    signIn();
    mockCutClaim({
      cardCount: 21,
      cardsHeldBack: 163,
      heldForPlan: false,
      cutAt: 'preview',
      cardsLeftOut: 4,
    });

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      await screen.findByText(
        /4 more lines were past the free limit and had no answer/
      )
    ).toBeInTheDocument();
    expect(screen.getByText('184 cards ready, 21 shown')).toBeInTheDocument();
  });

  it('counts the answerless lines in the month offer when the rest is saved', async () => {
    signIn();
    mockCutClaim({
      cardCount: 10,
      cardsHeldBack: 24,
      heldForPlan: true,
      cutAt: 'month',
      cardsLeftOut: 4,
    });

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      await screen.findByText('This deck has 10 of 38 cards')
    ).toBeInTheDocument();
    expect(
      screen.queryByText(
        /more lines were past the free limit and had no answer/
      )
    ).toBeNull();
  });

  it('says how many answerless lines a month cut left out when nothing was saved', async () => {
    signIn();
    mockCutClaim({
      cardCount: 10,
      cardsHeldBack: 24,
      heldForPlan: false,
      cutAt: 'month',
      cardsLeftOut: 4,
    });

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      await screen.findByText('This deck has 10 of 34 cards')
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /4 more lines were past the free limit and had no answer/
      )
    ).toBeInTheDocument();
  });

  it('offers the passes for the rest of a claim cut at the free month', async () => {
    signIn();
    mockCutClaim({
      cardCount: 10,
      cardsHeldBack: 24,
      heldForPlan: true,
      cutAt: 'month',
    });

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      await screen.findByText('This deck has 10 of 34 cards')
    ).toBeInTheDocument();
    expect(screen.queryByText(/cards ready, \d+ shown/)).toBeNull();
  });

  it('adds no extra line when the claim built one deck', async () => {
    signIn();
    mockPlanClaim();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      await screen.findByText("Your full deck is ready. It's in My decks too.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/more decks? (is|are) in My decks/)).toBeNull();
  });

  it('offers the passes for the rest of a sign-up claim cut to the preview', async () => {
    signIn();
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getUploads: vi.fn().mockResolvedValue([]),
      getHeldDeck: vi
        .fn()
        .mockResolvedValue({ cardCount: 21, cardsHeldBack: 163 }),
      claimHeldDeck: vi.fn().mockResolvedValue({
        status: 200,
        downloadKey: 'owner-key.apkg',
        cardCount: 21,
        deckName: 'notes',
        kind: 'signup',
        error: null,
        cardsHeldBack: 163,
        heldForPlan: true,
      }),
    } as unknown as ReturnType<typeof get2ankiApi>);

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      await screen.findByText('184 cards ready, 21 shown')
    ).toBeInTheDocument();
    expect(screen.getByText(/saved for 7 days/)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Semester Pass/ })
    ).toBeInTheDocument();
  });

  it('tells the account to re-upload when the rest of a preview could not be saved', async () => {
    signIn();
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getUploads: vi.fn().mockResolvedValue([]),
      getHeldDeck: vi
        .fn()
        .mockResolvedValue({ cardCount: 21, cardsHeldBack: 163 }),
      claimHeldDeck: vi.fn().mockResolvedValue({
        status: 200,
        downloadKey: 'owner-key.apkg',
        cardCount: 21,
        deckName: 'notes',
        kind: 'signup',
        error: null,
        cardsHeldBack: 163,
        heldForPlan: false,
      }),
    } as unknown as ReturnType<typeof get2ankiApi>);

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      await screen.findByText(
        'A free account gets the first 21. Get a pass, then drop the file again for all 184.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/saved for 7 days/)).not.toBeInTheDocument();
  });

  it('shows no pass offer after a full sign-up claim', async () => {
    signIn();
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getUploads: vi.fn().mockResolvedValue([]),
      getHeldDeck: vi
        .fn()
        .mockResolvedValue({ cardCount: 21, cardsHeldBack: 13 }),
      claimHeldDeck: vi.fn().mockResolvedValue({
        status: 200,
        downloadKey: 'owner-key.apkg',
        cardCount: 34,
        deckName: 'notes',
        kind: 'signup',
        error: null,
      }),
    } as unknown as ReturnType<typeof get2ankiApi>);

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      await screen.findByText("You're signed in. Download your deck below.")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Semester Pass/ })
    ).not.toBeInTheDocument();
  });

  it('reports a failed claim with its status and keeps the generic message', async () => {
    signIn();
    mockClaim({
      status: 500,
      error: { code: 'unknown', message: 'Something broke on our end.' },
    });
    const setErrorMessage = vi.fn();

    renderUploadForm(<UploadForm setErrorMessage={setErrorMessage} />);

    await waitFor(() => expect(setErrorMessage).toHaveBeenCalledTimes(1));
    const notice = setErrorMessage.mock.calls[0][0] as UserNotice;
    expect(notice).toBeInstanceOf(UserNotice);
    expect(notice.message).toBe('Conversion failed.');
    expect(mockReportClientError).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 500,
        message:
          'Held deck claim failed (HTTP 500): Something broke on our end.',
      }),
      { surface: 'held_deck_claim' }
    );
  });

  describe('after a checkout return', () => {
    afterEach(() => {
      vi.useRealTimers();
      globalThis.history.replaceState({}, '', '/');
    });

    function mockHoldAppearingLater() {
      const getHeldDeck = vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValue({ cardCount: 42, cardsHeldBack: 300 });
      const claimHeldDeck = vi.fn().mockResolvedValue({
        status: 200,
        downloadKey: 'full-deck.apkg',
        cardCount: 342,
        deckName: 'notes',
        kind: 'plan',
        error: null,
      });
      mockGet2ankiApi.mockReturnValue({
        startPassCheckout: vi.fn(),
        getUploads: vi.fn().mockResolvedValue([]),
        getHeldDeck,
        claimHeldDeck,
      } as unknown as ReturnType<typeof get2ankiApi>);
      return { getHeldDeck, claimHeldDeck };
    }

    it('keeps checking until the paid-for deck is visible, then claims it', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      globalThis.history.replaceState(
        {},
        '',
        '/upload?from=pass&session_id=cs_test_1'
      );
      signIn();
      const { getHeldDeck, claimHeldDeck } = mockHoldAppearingLater();

      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7000);
      });

      expect(getHeldDeck).toHaveBeenCalledTimes(3);
      await waitFor(() => expect(claimHeldDeck).toHaveBeenCalledTimes(1));
      expect(
        await screen.findByText(
          "Your full deck is ready. It's in My decks too."
        )
      ).toBeInTheDocument();
    });

    it('checks once when the visitor did not just come back from checkout', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      signIn();
      const { getHeldDeck, claimHeldDeck } = mockHoldAppearingLater();

      renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7000);
      });

      expect(getHeldDeck).toHaveBeenCalledTimes(1);
      expect(claimHeldDeck).not.toHaveBeenCalled();
    });
  });
});

describe('UploadForm PDF with no readable text', () => {
  beforeEach(() => {
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    globalThis.localStorage.clear();
    mockUseUserLocals.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    mockUseCardUsage.mockReturnValue(null);
  });

  afterEach(() => {
    delete (globalThis as AnalyticsGlobals).gtag;
    delete (globalThis as AnalyticsGlobals).hj;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    globalThis.localStorage.clear();
  });

  function selectFiles(container: HTMLElement, files: File[]) {
    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(fileInput, 'files', {
      value: files,
      configurable: true,
    });
    fileInput.removeAttribute('required');
  }

  function selectFile(container: HTMLElement, name: string) {
    selectFiles(container, [
      new File(['x'], name, { type: 'application/pdf' }),
    ]);
  }

  async function submitForm(container: HTMLElement) {
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
  }

  function sentFallback(fetchMock: ReturnType<typeof vi.fn>, call = 0) {
    const calls = fetchMock.mock.calls.filter(
      ([url]) => url === '/api/upload/file'
    );
    const body = calls[call]?.[1]?.body as FormData | undefined;
    return body?.get('pdf-fallback') ?? null;
  }

  // The server names the session each upload ran under: a signed-out
  // visitor unless a test signs someone in.
  const choiceResponse = (reason = 'no_text', session = 'none') => ({
    redirected: false,
    status: 409,
    clone: () => ({
      json: () =>
        Promise.resolve({
          code: 'choose_pdf_mode',
          reason,
          page_count: 14,
        }),
    }),
    text: () => Promise.resolve(JSON.stringify({ code: 'choose_pdf_mode' })),
    headers: new Headers({
      'Content-Type': 'application/json',
      'X-Upload-Owner': session,
    }),
  });

  const deckResponse = (headers: Record<string, string> = {}) => ({
    redirected: false,
    status: 200,
    headers: new Headers({
      'Content-Type': 'application/octet-stream',
      'File-Name': encodeURIComponent('scan.apkg'),
      'X-Card-Count': '7',
      ...headers,
    }),
    blob: () => Promise.resolve(new Blob(['apkg'])),
  });

  it('tells the server to ask for a PDF, but not for other files', async () => {
    const fetchMock = vi.fn().mockResolvedValue(choiceResponse());
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'scan.pdf');
    await submitForm(container);

    expect(sentFallback(fetchMock)).toBe('ask');
  });

  it('does not ask about files that cannot be a scanned PDF', async () => {
    const fetchMock = vi.fn().mockResolvedValue(deckResponse());
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'notes.md');
    await submitForm(container);

    expect(sentFallback(fetchMock)).toBeNull();
  });

  const noTextTitle = "We can't tell questions from answers in this PDF";
  const noTextBody =
    'It has text, but no clear question-and-answer split. Slides and scanned pages often look like this. Choose what the cards should be.';
  const singlePageNote = 'Each page became 1 card, as a picture of the page.';
  const pagePairsNote =
    'Every 2 pages became 1 card, as pictures of the pages.';

  const lockedCopy = {
    reason: 'locked',
    title: 'This PDF has no text we can read',
    body: "Its pages are likely scans or pictures, or the PDF is protected so its text can't be copied. Choose what the cards should be.",
  };

  const reasonCopy = [
    lockedCopy,
    { reason: 'no_text', title: noTextTitle, body: noTextBody },
    {
      reason: 'over_split',
      title: 'This PDF would make too many tiny cards',
      body: 'Its text breaks into lots of short lines. Choose what the cards should be instead.',
    },
  ];

  it.each(reasonCopy)(
    'says why a $reason PDF needs the question',
    async ({ reason, title, body }) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(choiceResponse(reason)));
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      selectFile(container, 'lecture.pdf');
      await submitForm(container);
      await screen.findByRole('button', { name: 'Two pages per card' });

      expect(screen.getByText(title, { selector: 'p' })).toBeInTheDocument();
      expect(screen.getByText(body)).toBeInTheDocument();
    }
  );

  it('gives a zip that holds a PDF the same reason', async () => {
    const fetchMock = vi.fn().mockResolvedValue(choiceResponse('over_split'));
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'lectures.zip');
    await submitForm(container);
    await screen.findByRole('button', { name: 'Two pages per card' });

    expect(sentFallback(fetchMock)).toBe('ask');
    expect(
      screen.getByText('This PDF would make too many tiny cards', {
        selector: 'p',
      })
    ).toBeInTheDocument();
  });

  it('asks once for a pick of several files, and resends every file with the choice', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(choiceResponse('over_split'))
      .mockResolvedValueOnce({
        redirected: false,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: () =>
          Promise.resolve({
            kind: 'batch',
            workspaceId: 'ws-1',
            deckCount: 2,
            decks: [
              {
                name: 'slides',
                filename: 'slides.apkg',
                downloadUrl: '/download/ws-1/slides.apkg',
              },
              {
                name: 'notes',
                filename: 'notes.apkg',
                downloadUrl: '/download/ws-1/notes.apkg',
              },
            ],
            bulkUrl: '/download/ws-1/bulk',
          }),
      });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFiles(container, [
      new File(['%PDF'], 'slides.pdf', { type: 'application/pdf' }),
      new File(['# Notes'], 'notes.md', { type: 'text/markdown' }),
    ]);
    await submitForm(container);

    expect(sentFallback(fetchMock)).toBe('ask');
    expect(
      await screen.findByText('This PDF would make too many tiny cards', {
        selector: 'p',
      })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'One card per page' }));
    await screen.findAllByText('2 decks ready');

    const resend = fetchMock.mock.calls[1][1].body as FormData;
    expect(
      resend.getAll('pakker').map((entry) => (entry as File).name)
    ).toEqual(['slides.pdf', 'notes.md']);
    expect(sentFallback(fetchMock, 1)).toBe('single');
    expect(screen.queryByText(singlePageNote)).toBeNull();
  });

  it('names the page images when only the PDF in a pick of several files makes a deck', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(choiceResponse())
      .mockResolvedValueOnce(deckResponse({ 'X-Pdf-Fallback': 'pairs' }));
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFiles(container, [
      new File(['%PDF'], 'slides.pdf', { type: 'application/pdf' }),
      new File(['jpeg'], 'photo.jpg', { type: 'image/jpeg' }),
    ]);
    await submitForm(container);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Two pages per card' })
    );

    expect(await screen.findByText(pagePairsNote)).toBeInTheDocument();
    const resend = fetchMock.mock.calls[1][1].body as FormData;
    expect(
      resend.getAll('pakker').map((entry) => (entry as File).name)
    ).toEqual(['slides.pdf', 'photo.jpg']);
  });

  it('asks a signed-out visitor who continues past the AI preview without AI, and never previews again', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        redirected: false,
        status: 200,
        headers: new Headers({
          'Content-Type': 'application/json',
          'X-Upload-Owner': 'none',
        }),
        json: () =>
          Promise.resolve({
            kind: 'ai_preview',
            cardCount: 1,
            cards: [{ front: 'What is osmosis?', back: 'Water moving' }],
          }),
      })
      .mockResolvedValueOnce(choiceResponse('no_text'))
      .mockResolvedValueOnce(deckResponse({ 'X-Pdf-Fallback': 'pairs' }));
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn />
    );
    selectFile(container, 'slides.pdf');
    await submitForm(container);
    expect(aiFlagFromFetch(fetchMock, '/api/upload/file')).toBe('true');

    fireEvent.click(
      await screen.findByRole('button', { name: 'Continue without AI' })
    );

    expect(
      await screen.findByText(noTextTitle, { selector: 'p' })
    ).toBeInTheDocument();
    expect(screen.getByText(noTextBody)).toBeInTheDocument();
    const afterGate = fetchMock.mock.calls[1][1].body as FormData;
    expect(afterGate.get('claude-ai-flashcards')).toBe('false');
    expect(afterGate.get('pdf-fallback')).toBe('ask');

    fireEvent.click(screen.getByRole('button', { name: 'Two pages per card' }));

    expect(await screen.findByText(pagePairsNote)).toBeInTheDocument();
    const afterChoice = fetchMock.mock.calls[2][1].body as FormData;
    expect(afterChoice.get('claude-ai-flashcards')).toBe('false');
    expect(afterChoice.get('pdf-fallback')).toBe('pairs');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    { who: 'a free account', locals: { subscriber: false }, aiButton: false },
    {
      who: 'a pass holder',
      locals: { subscriber: true, passKind: '120d' },
      aiButton: true,
    },
  ])(
    'gives $who the same reason above the choices',
    async ({ locals, aiButton }) => {
      mockUseUserLocals.mockReturnValue({
        data: { user: { id: 7 }, locals },
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useUserLocals>);
      mockGet2ankiApi.mockReturnValue({
        startPassCheckout: vi.fn(),
        getUploads: vi.fn().mockResolvedValue([]),
        getHeldDeck: vi.fn().mockResolvedValue(null),
      } as unknown as ReturnType<typeof get2ankiApi>);
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(choiceResponse('no_text', '7'))
      );
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      selectFile(container, 'lecture.pdf');
      await submitForm(container);
      await screen.findByRole('button', { name: 'Two pages per card' });

      expect(
        screen.getByText(noTextTitle, { selector: 'p' })
      ).toBeInTheDocument();
      expect(screen.getByText(noTextBody)).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Make cards with AI' }) != null
      ).toBe(aiButton);
    }
  );

  it.each(reasonCopy)(
    'announces why a $reason PDF needs the question to screen readers',
    async ({ reason, title }) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(choiceResponse(reason)));
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      selectFile(container, 'lecture.pdf');
      await submitForm(container);
      await screen.findByRole('button', { name: 'Two pages per card' });

      expect(container.querySelector('output')?.textContent).toBe(title);
    }
  );

  it.each(reasonCopy)(
    'reports the $reason question, and the pick made on it',
    async ({ reason }) => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(choiceResponse(reason))
          .mockResolvedValueOnce(deckResponse({ 'X-Pdf-Fallback': 'pairs' }))
      );
      const trackMock = vi.mocked(track);
      trackMock.mockClear();
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      selectFile(container, 'lecture.pdf');
      await submitForm(container);
      fireEvent.click(
        await screen.findByRole('button', { name: 'Two pages per card' })
      );
      await screen.findByText(pagePairsNote);

      expect(trackMock).toHaveBeenCalledWith('pdf_fallback_choice_shown', {
        reason,
        pageBucket: '11-50',
      });
      expect(trackMock).toHaveBeenCalledWith('pdf_fallback_chosen', {
        mode: 'pairs',
        reason,
        remembered: false,
      });
    }
  );

  it.each([
    {
      usage: 'loading',
      cardUsage: {
        cards_used: 0,
        cards_limit: 100,
        unlimited: false,
        loading: true,
      },
    },
    {
      // What useCardUsage reports when its request fails.
      usage: 'unavailable',
      cardUsage: {
        cards_used: 0,
        cards_limit: 100,
        unlimited: false,
        loading: false,
      },
    },
  ])(
    'asks a free account over its limit while its card usage is $usage',
    async ({ cardUsage }) => {
      mockUseUserLocals.mockReturnValue({
        data: { user: { id: 7 }, locals: { subscriber: false } },
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useUserLocals>);
      mockGet2ankiApi.mockReturnValue({
        startPassCheckout: vi.fn(),
        getUploads: vi.fn().mockResolvedValue([]),
        getHeldDeck: vi.fn().mockResolvedValue(null),
      } as unknown as ReturnType<typeof get2ankiApi>);
      mockUseCardUsage.mockReturnValue(cardUsage);
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(choiceResponse('no_text', '7'))
      );
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      expect(
        (container.querySelector('#pakker') as HTMLInputElement).disabled
      ).toBe(false);
      selectFile(container, 'lecture.pdf');
      await submitForm(container);
      await screen.findByRole('button', { name: 'Two pages per card' });

      expect(
        screen.getByText(noTextTitle, { selector: 'p' })
      ).toBeInTheDocument();
      expect(screen.getByText(noTextBody)).toBeInTheDocument();
    }
  );

  it('asks a signed-out visitor with AI on when the AI preview has nothing to show', async () => {
    const fetchMock = vi.fn().mockResolvedValue(choiceResponse('locked'));
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn />
    );
    selectFile(container, 'scan.pdf');
    await submitForm(container);
    await screen.findByRole('button', { name: 'Two pages per card' });

    const sent = fetchMock.mock.calls[0][1].body as FormData;
    expect(sent.get('claude-ai-flashcards')).toBe('true');
    expect(sent.get('pdf-fallback')).toBe('ask');
    expect(
      screen.getByText(lockedCopy.title, { selector: 'p' })
    ).toBeInTheDocument();
    expect(screen.getByText(lockedCopy.body)).toBeInTheDocument();
  });

  it.each([
    {
      ai: 'off',
      aiFlag: 'false',
      deckHeaders: { 'X-Pdf-Fallback': 'pairs' },
      noteShown: true,
    },
    // Claude wrote that deck, so the server sends no X-Pdf-Fallback.
    {
      ai: 'on',
      aiFlag: 'true',
      deckHeaders: {} as Record<string, string>,
      noteShown: false,
    },
  ])(
    'asks a pass holder without an account, with AI $ai, and names page images only on a deck of them',
    async ({ aiFlag, deckHeaders, noteShown }) => {
      storePassToken('cs_pass');
      globalThis.localStorage.setItem('claude-ai-flashcards', aiFlag);
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(choiceResponse())
        .mockResolvedValueOnce(deckResponse(deckHeaders));
      vi.stubGlobal('fetch', fetchMock);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      selectFile(container, 'slides.pdf');
      await submitForm(container);
      expect(
        await screen.findByText(noTextTitle, { selector: 'p' })
      ).toBeInTheDocument();

      fireEvent.click(
        screen.getByRole('button', { name: 'Two pages per card' })
      );
      await waitFor(() =>
        expect(container.querySelector('output')?.textContent).toBe(
          'Your deck is ready: 7 cards.'
        )
      );

      const resend = fetchMock.mock.calls[1][1];
      expect(resend.headers).toMatchObject({ 'X-Pass-Token': 'cs_pass' });
      expect((resend.body as FormData).get('claude-ai-flashcards')).toBe(
        aiFlag
      );
      expect(sentFallback(fetchMock, 1)).toBe('pairs');
      expect(screen.queryByText(pagePairsNote) != null).toBe(noteShown);
    }
  );

  it('offers the choices, and resends the same file with the one picked', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(choiceResponse())
      .mockResolvedValueOnce(deckResponse({ 'X-Pdf-Fallback': 'single' }));
    vi.stubGlobal('fetch', fetchMock);
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'scan.pdf');
    await submitForm(container);

    expect(
      await screen.findByText(noTextTitle, { selector: 'p' })
    ).toBeInTheDocument();
    const pairs = screen.getByRole('button', { name: 'Two pages per card' });
    const single = screen.getByRole('button', { name: 'One card per page' });
    expect(
      pairs.compareDocumentPosition(single) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(
      screen.queryByRole('button', { name: 'Make cards with AI' })
    ).toBeNull();
    expect(trackMock).toHaveBeenCalledWith('pdf_fallback_choice_shown', {
      reason: 'no_text',
      pageBucket: '11-50',
    });

    fireEvent.click(single);

    expect(await screen.findByText(singlePageNote)).toBeInTheDocument();
    expect(trackMock).toHaveBeenCalledWith('pdf_fallback_chosen', {
      mode: 'single',
      reason: 'no_text',
      remembered: false,
    });
    expect(sentFallback(fetchMock, 1)).toBe('single');
    const second = fetchMock.mock.calls[1][1].body as FormData;
    expect((second.get('pakker') as File).name).toBe('scan.pdf');
    expect(globalThis.localStorage.getItem('pdf-fallback')).toBeNull();
  });

  it('remembers the choice when asked, and uses it without asking again', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(choiceResponse())
      .mockResolvedValueOnce(deckResponse({ 'X-Pdf-Fallback': 'pairs' }));
    vi.stubGlobal('fetch', fetchMock);
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'scan.pdf');
    await submitForm(container);
    await screen.findByText(noTextTitle, { selector: 'p' });

    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'Remember my choice on this device',
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Two pages per card' }));

    await screen.findByText(pagePairsNote);
    expect(trackMock).toHaveBeenCalledWith('pdf_fallback_chosen', {
      mode: 'pairs',
      reason: 'no_text',
      remembered: true,
    });
    expect(globalThis.localStorage.getItem('pdf-fallback')).toBe('pairs');
    expect(
      screen.getByRole('button', { name: 'Ask me next time' })
    ).toBeInTheDocument();
  });

  it('sends a remembered choice instead of asking', async () => {
    globalThis.localStorage.setItem('pdf-fallback', 'single');
    const fetchMock = vi.fn().mockResolvedValue(deckResponse());
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'scan.pdf');
    await submitForm(container);

    expect(sentFallback(fetchMock)).toBe('single');
  });

  it('says what a remembered choice made, without asking first', async () => {
    globalThis.localStorage.setItem('pdf-fallback', 'pairs');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(deckResponse({ 'X-Pdf-Fallback': 'pairs' }))
    );
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'slides.pdf');
    await submitForm(container);

    expect(await screen.findByText(pagePairsNote)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Two pages per card' })
    ).toBeNull();
  });

  it('says what a Dropbox PDF made, without asking first', async () => {
    vi.stubEnv('REACT_APP_DROPBOX_APP_KEY', 'test-key');
    vi.stubGlobal('Dropbox', {
      choose: ({ success }: { success: (files: unknown[]) => void }) => {
        success([
          {
            id: 'id:1',
            name: 'slides.pdf',
            bytes: 200,
            icon: 'page_white_acrobat',
            isDir: false,
            link: 'https://dl.dropboxusercontent.com/x/slides.pdf',
            linkType: 'direct',
          },
        ]);
      },
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValue(deckResponse({ 'X-Pdf-Fallback': 'pairs' }));
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    const chooser = container.querySelector(
      'button[aria-label="Choose from Dropbox"]'
    ) as HTMLButtonElement;
    await act(async () => {
      chooser.click();
    });

    expect(await screen.findByText(pagePairsNote)).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([url]) => url === '/api/upload/dropbox')
    ).toBe(true);
    expect(
      screen.queryByRole('button', { name: 'Two pages per card' })
    ).toBeNull();
  });

  it('lets the person take a remembered choice back', async () => {
    globalThis.localStorage.setItem('pdf-fallback', 'single');
    const fetchMock = vi
      .fn()
      .mockResolvedValue(deckResponse({ 'X-Pdf-Fallback': 'single' }));
    vi.stubGlobal('fetch', fetchMock);
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    selectFile(container, 'scan.pdf');
    await submitForm(container);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Ask me next time' })
    );

    expect(globalThis.localStorage.getItem('pdf-fallback')).toBeNull();
    expect(trackMock).toHaveBeenCalledWith('pdf_fallback_forgotten');
    expect(
      screen.queryByRole('button', { name: 'Ask me next time' })
    ).toBeNull();
  });

  describe('for a visitor without an account', () => {
    const visitorWithoutAccount = {
      user: null,
      locals: { owner: 0, patreon: false, subscriber: false },
      features: {},
    };

    beforeEach(() => {
      mockUseUserLocals.mockReturnValue({
        data: visitorWithoutAccount,
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn().mockResolvedValue({
          data: visitorWithoutAccount,
          status: 'success',
          isError: false,
        }),
      } as unknown as ReturnType<typeof useUserLocals>);
      mockGet2ankiApi.mockReturnValue({
        startPassCheckout: vi.fn(),
        getUploads: vi.fn().mockResolvedValue([]),
        getHeldDeck: vi.fn().mockResolvedValue(null),
      } as unknown as ReturnType<typeof get2ankiApi>);
    });

    it.each(['slides.pdf', 'lectures.zip'])(
      'makes %s two pages per card without asking first',
      async (name) => {
        const fetchMock = vi
          .fn()
          .mockResolvedValue(deckResponse({ 'X-Pdf-Fallback': 'pairs' }));
        vi.stubGlobal('fetch', fetchMock);
        const trackMock = vi.mocked(track);
        trackMock.mockClear();
        const { container } = renderUploadForm(
          <UploadForm setErrorMessage={vi.fn()} />
        );
        selectFile(container, name);
        await submitForm(container);

        expect(await screen.findByText(pagePairsNote)).toBeInTheDocument();
        expect(sentFallback(fetchMock)).toBe('pairs');
        expect(
          screen.queryByRole('button', { name: 'Two pages per card' })
        ).toBeNull();
        expect(trackMock).not.toHaveBeenCalledWith(
          'pdf_fallback_choice_shown',
          expect.anything()
        );
      }
    );

    it('keeps two pages per card when page pairs holds only the seeded default', async () => {
      syncLocalStorage([
        new CardOption(
          'pdf-page-pairs',
          'Two pages make one card',
          'Every 2 pages become one image card.',
          false
        ),
      ]);
      const fetchMock = vi
        .fn()
        .mockResolvedValue(deckResponse({ 'X-Pdf-Fallback': 'pairs' }));
      vi.stubGlobal('fetch', fetchMock);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      selectFile(container, 'slides.pdf');
      await submitForm(container);

      expect(globalThis.localStorage.getItem('pdf-page-pairs')).toBe('false');
      expect(await screen.findByText(pagePairsNote)).toBeInTheDocument();
      expect(sentFallback(fetchMock)).toBe('pairs');
    });

    it('makes one card per page when the visitor turned page pairs off', async () => {
      globalThis.localStorage.setItem('pdf-page-pairs', 'false');
      recordPdfPagePairsChoice();
      const fetchMock = vi
        .fn()
        .mockResolvedValue(deckResponse({ 'X-Pdf-Fallback': 'single' }));
      vi.stubGlobal('fetch', fetchMock);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      selectFile(container, 'slides.pdf');
      await submitForm(container);

      expect(await screen.findByText(singlePageNote)).toBeInTheDocument();
      expect(sentFallback(fetchMock)).toBe('single');
      expect(
        screen.getByRole('button', { name: 'Make two pages per card instead' })
      ).toBeInTheDocument();
    });

    it('keeps two pages per card when the visitor turned page pairs on', async () => {
      globalThis.localStorage.setItem('pdf-page-pairs', 'true');
      const fetchMock = vi
        .fn()
        .mockResolvedValue(deckResponse({ 'X-Pdf-Fallback': 'pairs' }));
      vi.stubGlobal('fetch', fetchMock);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      selectFile(container, 'slides.pdf');
      await submitForm(container);

      expect(await screen.findByText(pagePairsNote)).toBeInTheDocument();
      expect(sentFallback(fetchMock)).toBe('pairs');
    });

    it('keeps a remembered layout over the page pairs setting', async () => {
      globalThis.localStorage.setItem('pdf-page-pairs', 'false');
      recordPdfPagePairsChoice();
      globalThis.localStorage.setItem('pdf-fallback', 'pairs');
      const fetchMock = vi
        .fn()
        .mockResolvedValue(deckResponse({ 'X-Pdf-Fallback': 'pairs' }));
      vi.stubGlobal('fetch', fetchMock);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      selectFile(container, 'slides.pdf');
      await submitForm(container);

      expect(await screen.findByText(pagePairsNote)).toBeInTheDocument();
      expect(sentFallback(fetchMock)).toBe('pairs');
    });

    it('makes the same file one card per page when asked from the deck', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(deckResponse({ 'X-Pdf-Fallback': 'pairs' }))
        .mockResolvedValueOnce(deckResponse({ 'X-Pdf-Fallback': 'single' }));
      vi.stubGlobal('fetch', fetchMock);
      const trackMock = vi.mocked(track);
      trackMock.mockClear();
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn />
      );
      selectFile(container, 'slides.pdf');
      await submitForm(container);

      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Make one card per page instead',
        })
      );

      expect(await screen.findByText(singlePageNote)).toBeInTheDocument();
      expect(trackMock).toHaveBeenCalledWith('pdf_fallback_switched', {
        mode: 'single',
      });
      const resend = fetchMock.mock.calls[1][1].body as FormData;
      expect((resend.get('pakker') as File).name).toBe('slides.pdf');
      expect(resend.get('pdf-fallback')).toBe('single');
      expect(resend.get('claude-ai-flashcards')).toBe('false');
      expect(
        screen.queryByRole('button', {
          name: 'Make two pages per card instead',
        })
      ).toBeNull();
    });

    it('offers two pages per card when a remembered choice made one card per page', async () => {
      globalThis.localStorage.setItem('pdf-fallback', 'single');
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(deckResponse({ 'X-Pdf-Fallback': 'single' }))
      );
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      selectFile(container, 'slides.pdf');
      await submitForm(container);

      expect(await screen.findByText(singlePageNote)).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Make two pages per card instead' })
      ).toBeInTheDocument();
    });

    it('asks a visitor who holds a pass', async () => {
      storePassToken('cs_pass');
      const fetchMock = vi.fn().mockResolvedValue(choiceResponse());
      vi.stubGlobal('fetch', fetchMock);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      selectFile(container, 'slides.pdf');
      await submitForm(container);

      expect(
        await screen.findByRole('button', { name: 'Two pages per card' })
      ).toBeInTheDocument();
      expect(sentFallback(fetchMock)).toBe('ask');
    });

    it('makes two pages per card after the AI preview, without asking', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({
          redirected: false,
          status: 200,
          headers: new Headers({
            'Content-Type': 'application/json',
            'X-Upload-Owner': 'none',
          }),
          json: () =>
            Promise.resolve({
              kind: 'ai_preview',
              cardCount: 1,
              cards: [{ front: 'What is osmosis?', back: 'Water moving' }],
            }),
        })
        .mockResolvedValueOnce(deckResponse({ 'X-Pdf-Fallback': 'pairs' }));
      vi.stubGlobal('fetch', fetchMock);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} aiOn />
      );
      selectFile(container, 'slides.pdf');
      await submitForm(container);

      fireEvent.click(
        await screen.findByRole('button', { name: 'Continue without AI' })
      );

      expect(await screen.findByText(pagePairsNote)).toBeInTheDocument();
      const afterGate = fetchMock.mock.calls[1][1].body as FormData;
      expect(afterGate.get('claude-ai-flashcards')).toBe('false');
      expect(afterGate.get('pdf-fallback')).toBe('pairs');
      expect(
        screen.getByRole('button', { name: 'Make one card per page instead' })
      ).toBeInTheDocument();
    });
  });

  it.each([
    { who: 'a free account', locals: { subscriber: false }, pagePairs: null },
    {
      who: 'a paying account',
      locals: { subscriber: true, passKind: '120d' },
      pagePairs: null,
    },
    {
      who: 'a free account with page pairs off',
      locals: { subscriber: false },
      pagePairs: 'false',
    },
    {
      who: 'a paying account with page pairs off',
      locals: { subscriber: true, passKind: '120d' },
      pagePairs: 'false',
    },
  ])(
    'asks $who, and offers no switch on the deck',
    async ({ locals, pagePairs }) => {
      if (pagePairs != null) {
        globalThis.localStorage.setItem('pdf-page-pairs', pagePairs);
        recordPdfPagePairsChoice();
      }
      mockUseUserLocals.mockReturnValue({
        data: { user: { id: 7 }, locals },
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useUserLocals>);
      mockGet2ankiApi.mockReturnValue({
        startPassCheckout: vi.fn(),
        getUploads: vi.fn().mockResolvedValue([]),
        getHeldDeck: vi.fn().mockResolvedValue(null),
      } as unknown as ReturnType<typeof get2ankiApi>);
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(choiceResponse('no_text', '7'))
        .mockResolvedValueOnce(
          deckResponse({ 'X-Pdf-Fallback': 'pairs', 'X-Upload-Owner': '7' })
        );
      vi.stubGlobal('fetch', fetchMock);
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      selectFile(container, 'lecture.pdf');
      await submitForm(container);
      fireEvent.click(
        await screen.findByRole('button', { name: 'Two pages per card' })
      );

      expect(await screen.findByText(pagePairsNote)).toBeInTheDocument();
      expect(sentFallback(fetchMock)).toBe('ask');
      expect(
        screen.queryByRole('button', { name: 'Make one card per page instead' })
      ).toBeNull();
    }
  );
});

describe('UploadForm last deck for a signed-out guest', () => {
  const TOKEN = '0b6f2c1e-3a4d-4e5f-8a9b-1c2d3e4f5a6b';
  const signedOutVisitor = {
    user: null,
    locals: { owner: 0, patreon: false, subscriber: false },
    features: {},
  } as unknown as ReturnType<typeof useUserLocals>['data'];
  const signedInVisitor = {
    user: { id: 8, email: 'free@example.com' },
    locals: { owner: 8, patreon: false, subscriber: false },
    features: {},
  } as unknown as ReturnType<typeof useUserLocals>['data'];
  const trackMock = vi.mocked(track);

  function showVisitor(data: ReturnType<typeof useUserLocals>['data']) {
    mockUseUserLocals.mockReturnValue({
      data,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi
        .fn()
        .mockResolvedValue({ data, status: 'success', isError: false }),
    } as unknown as ReturnType<typeof useUserLocals>);
  }

  function stubRecovery(getAnonymousRecoveredDeck: Mock) {
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getUploads: vi.fn().mockResolvedValue([]),
      getHeldDeck: vi.fn().mockResolvedValue(null),
      getAnonymousRecoveredDeck,
    } as unknown as ReturnType<typeof get2ankiApi>);
  }

  async function keepDeck() {
    await keepLastDeck({ recoveryToken: TOKEN, deckName: 'Biology.apkg' });
  }

  function closeAndReopenBrowser() {
    document.cookie =
      '2anki_deck_session=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  }

  function deckResponse(): Mock {
    return vi.fn().mockResolvedValue({
      redirected: false,
      status: 200,
      headers: new Headers({
        'Content-Type': 'application/octet-stream',
        'File-Name': 'Biology.apkg',
        'X-Card-Count': '120',
      }),
      blob: () => Promise.resolve(new Blob(['apkg'])),
    });
  }

  async function uploadFile(container: HTMLElement) {
    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(fileInput, 'files', {
      value: [new File(['x'], 'biology.html', { type: 'text/html' })],
      configurable: true,
    });
    fileInput.removeAttribute('required');
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
    });
  }

  function sentRecoveryToken(fetchMock: Mock): string | undefined {
    const call = fetchMock.mock.calls.find(
      ([url]) => url === '/api/upload/file'
    );
    const headers = call?.[1]?.headers as Record<string, string> | undefined;
    return headers?.['X-Recovery-Token'];
  }

  beforeEach(() => {
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:last-deck');
    globalThis.URL.revokeObjectURL = vi.fn();
    trackMock.mockClear();
  });

  afterEach(() => {
    globalThis.localStorage.removeItem('2anki_pass_token');
    mockUseUserLocals.mockReset();
    mockGet2ankiApi.mockReset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetLastDeckStoreForTests();
  });

  it('tells the page the zone is busy while the last deck is on offer, and idle without one', async () => {
    showVisitor(signedOutVisitor);
    stubRecovery(vi.fn());
    const first = renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    await act(async () => {
      await getLastDeckStore().load();
    });
    expect(readUploadZoneActivity()).toBe('idle');
    first.unmount();

    await keepDeck();
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    await screen.findByText(/Your last deck,/);

    await waitFor(() => expect(readUploadZoneActivity()).toBe('busy'));
  });

  it('keeps the deck of a signed-out upload that used a pass', async () => {
    showVisitor(signedOutVisitor);
    stubRecovery(vi.fn());
    globalThis.localStorage.setItem('2anki_pass_token', 'cs_pass');
    const fetchMock = deckResponse();
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadFile(container);

    await waitFor(async () =>
      expect(await getLastDeckStore().load()).toMatchObject({
        recoveryToken: sentRecoveryToken(fetchMock),
        deckName: 'Biology.apkg',
      })
    );
  });

  it('keeps the deck of a pass upload made on a sample form, without offering it there', async () => {
    showVisitor(signedOutVisitor);
    stubRecovery(vi.fn());
    globalThis.localStorage.setItem('2anki_pass_token', 'cs_pass');
    const fetchMock = deckResponse();
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} sample />
    );
    await uploadFile(container);

    await waitFor(async () =>
      expect(await getLastDeckStore().load()).toMatchObject({
        recoveryToken: sentRecoveryToken(fetchMock),
        deckName: 'Biology.apkg',
      })
    );
    expect(
      screen.queryByText(/can be downloaded again until/)
    ).not.toBeInTheDocument();
  });

  it('keeps the deck of a no-pass upload made on a sample form, without offering it there', async () => {
    showVisitor(signedOutVisitor);
    stubRecovery(vi.fn());
    const fetchMock = deckResponse();
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} sample />
    );
    await uploadFile(container);

    await waitFor(async () =>
      expect(await getLastDeckStore().load()).toMatchObject({
        recoveryToken: sentRecoveryToken(fetchMock),
        deckName: 'Biology.apkg',
      })
    );
    expect(
      screen.queryByText(/can be downloaded again until/)
    ).not.toBeInTheDocument();
  });

  it('delivers a guest deck on a browser without crypto.randomUUID', async () => {
    showVisitor(signedOutVisitor);
    stubRecovery(vi.fn());
    closeAndReopenBrowser();
    vi.stubGlobal('crypto', {
      getRandomValues: globalThis.crypto.getRandomValues.bind(
        globalThis.crypto
      ),
    });
    vi.stubGlobal('fetch', deckResponse());

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadFile(container);

    expect(
      (await screen.findAllByText(/Your deck is ready/)).length
    ).toBeGreaterThan(0);
  });

  it('keeps the deck of a signed-out upload without a pass', async () => {
    showVisitor(signedOutVisitor);
    stubRecovery(vi.fn());
    const fetchMock = deckResponse();
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadFile(container);

    expect(
      (await screen.findAllByText(/Your deck is ready/)).length
    ).toBeGreaterThan(0);
    await waitFor(async () =>
      expect(await getLastDeckStore().load()).toMatchObject({
        recoveryToken: sentRecoveryToken(fetchMock),
        deckName: 'Biology.apkg',
      })
    );
  });

  it('offers the last deck on the idle drop zone while signed out', async () => {
    showVisitor(signedOutVisitor);
    stubRecovery(vi.fn());
    await keepDeck();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      await screen.findByText(/can be downloaded again until/)
    ).toHaveTextContent(/^Your last deck, Biology, can be downloaded again/);
    expect(
      screen.getByRole('button', { name: 'Download' })
    ).toHaveAccessibleDescription(/^Your last deck, Biology,/);
  });

  it('offers no deck name and no download to a later browser session, and forgets that deck', async () => {
    showVisitor(signedOutVisitor);
    stubRecovery(vi.fn());
    await keepDeck();
    closeAndReopenBrowser();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    await waitFor(async () =>
      expect(await getLastDeckStore().load()).toBeNull()
    );
    expect(screen.queryByText(/Your last deck,/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Biology/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Download' })
    ).not.toBeInTheDocument();
  });

  it('offers nothing on the sample form of the home page', async () => {
    showVisitor(signedOutVisitor);
    stubRecovery(vi.fn());
    await keepDeck();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} sample />);
    await act(async () => {
      expect(await getLastDeckStore().load()).toMatchObject({
        recoveryToken: TOKEN,
      });
    });

    expect(
      screen.queryByText(/can be downloaded again until/)
    ).not.toBeInTheDocument();
  });

  it('keeps and offers the deck when the stored pass had already expired', async () => {
    showVisitor(signedOutVisitor);
    stubRecovery(vi.fn());
    globalThis.localStorage.setItem('2anki_pass_token', 'cs_expired');
    const fetchMock = deckResponse();
    vi.stubGlobal('fetch', fetchMock);

    const first = renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    await uploadFile(first.container);
    await waitFor(async () =>
      expect(await getLastDeckStore().load()).toMatchObject({
        recoveryToken: sentRecoveryToken(fetchMock),
      })
    );
    first.unmount();
    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);

    expect(
      await screen.findByText(/can be downloaded again until/)
    ).toHaveTextContent(/^Your last deck, Biology,/);
  });

  it('offers nothing once the visitor is signed in', async () => {
    showVisitor(signedInVisitor);
    stubRecovery(vi.fn());
    await keepDeck();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    await act(async () => {
      expect(await getLastDeckStore().load()).toMatchObject({
        recoveryToken: TOKEN,
      });
    });

    expect(
      screen.queryByText(/can be downloaded again until/)
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Download' })
    ).not.toBeInTheDocument();
  });

  it('tells a signed-in visitor to upload again when their guest deck was no longer stored', async () => {
    showVisitor(signedInVisitor);
    stubRecovery(vi.fn());

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    act(() => reportLastDeckGoneAtSignIn('Biology.apkg'));

    expect(await screen.findByText(/was no longer stored/)).toHaveTextContent(
      "Your last deck, Biology, was no longer stored, so it isn't in My decks. Upload the file again to add it."
    );
  });

  it('drops the no-longer-kept line once a new upload starts', async () => {
    showVisitor(signedInVisitor);
    stubRecovery(vi.fn());
    vi.stubGlobal('fetch', deckResponse());
    reportLastDeckGoneAtSignIn('Biology.apkg');

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    expect(await screen.findByText(/was no longer stored/)).toBeInTheDocument();
    await uploadFile(container);

    expect(lastDeckGoneAtSignIn()).toBeNull();
    expect(screen.queryByText(/was no longer stored/)).not.toBeInTheDocument();
  });

  it('shows no no-longer-kept line while signed out', async () => {
    showVisitor(signedOutVisitor);
    stubRecovery(vi.fn());
    reportLastDeckGoneAtSignIn('Biology.apkg');

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    await act(async () => {
      await getLastDeckStore().load();
    });

    expect(screen.queryByText(/was no longer stored/)).not.toBeInTheDocument();
  });

  it('fetches the stored deck and starts the download', async () => {
    showVisitor(signedOutVisitor);
    const getAnonymousRecoveredDeck = vi
      .fn()
      .mockResolvedValue(new Blob(['apkg']));
    stubRecovery(getAnonymousRecoveredDeck);
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    await keepDeck();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }));

    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(getAnonymousRecoveredDeck).toHaveBeenCalledWith(TOKEN);
    expect(trackMock).toHaveBeenCalledWith('anon_deck_refetched', {
      outcome: 'downloaded',
    });
  });

  it('removes the line and the record when the deck is gone', async () => {
    showVisitor(signedOutVisitor);
    stubRecovery(vi.fn().mockResolvedValue(null));
    const setErrorMessage = vi.fn();
    await keepDeck();

    renderUploadForm(<UploadForm setErrorMessage={setErrorMessage} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }));

    const gone = await screen.findByText(
      'That deck is no longer stored. Upload the file again.'
    );
    expect(
      screen.queryByText(/can be downloaded again until/)
    ).not.toBeInTheDocument();
    await waitFor(() => expect(gone).toHaveFocus());
    expect(await getLastDeckStore().load()).toBeNull();
    expect(trackMock).toHaveBeenCalledWith('anon_deck_refetched', {
      outcome: 'expired',
    });
    expect(setErrorMessage).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the deck and says the download did not start on a network error', async () => {
    showVisitor(signedOutVisitor);
    stubRecovery(vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await keepDeck();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }));

    expect(
      await screen.findByText(
        "The download didn't start. Check your connection and try again."
      )
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Download' })).toHaveFocus()
    );
    expect(trackMock).toHaveBeenCalledWith('anon_deck_refetched', {
      outcome: 'failed',
    });
    expect(await getLastDeckStore().load()).toMatchObject({
      recoveryToken: TOKEN,
    });
  });

  it('keeps the deck and says it cannot be downloaded when the server refuses', async () => {
    showVisitor(signedOutVisitor);
    stubRecovery(vi.fn().mockRejectedValue(new RecoveryUnavailableError(403)));
    await keepDeck();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }));

    expect(
      await screen.findByText(
        "Couldn't download the deck right now. Try again later."
      )
    ).toBeInTheDocument();
    expect(await getLastDeckStore().load()).toMatchObject({
      recoveryToken: TOKEN,
    });
    expect(trackMock).toHaveBeenCalledWith('anon_deck_refetched', {
      outcome: 'unavailable',
    });
  });

  it('keeps the deck when the download breaks part-way through', async () => {
    showVisitor(signedOutVisitor);
    stubRecovery(vi.fn().mockResolvedValue(null));
    globalThis.localStorage.setItem('2anki_pass_token', 'cs_pass');
    const fetchMock = vi.fn().mockResolvedValue({
      redirected: false,
      status: 200,
      headers: new Headers({
        'Content-Type': 'application/octet-stream',
        'File-Name': 'Biology.apkg',
        'X-Card-Count': '120',
      }),
      blob: () => Promise.reject(new TypeError('network error')),
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadFile(container);

    await waitFor(async () =>
      expect(await getLastDeckStore().load()).toMatchObject({
        recoveryToken: sentRecoveryToken(fetchMock),
        deckName: 'Biology.apkg',
      })
    );
  });

  it('says storage is busy when the server answers 503', async () => {
    showVisitor(signedOutVisitor);
    stubRecovery(vi.fn().mockRejectedValue(new RecoveryStorageBusyError()));
    await keepDeck();

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} />);
    const download = await screen.findByRole('button', { name: 'Download' });
    const status = download.parentElement!.querySelector('[role="status"]');
    expect(status).toBeEmptyDOMElement();
    fireEvent.click(download);

    await waitFor(() =>
      expect(status).toHaveTextContent(
        'Storage is busy right now. Try the download again in a moment.'
      )
    );
    await waitFor(() => expect(download).toHaveFocus());
    expect(trackMock).toHaveBeenCalledWith('anon_deck_refetched', {
      outcome: 'busy',
    });
    expect(await getLastDeckStore().load()).toMatchObject({
      recoveryToken: TOKEN,
    });
  });
});

describe('UploadForm folded toggles notice, signed in', () => {
  const freeSignedInData = {
    user: { id: 2, email: 'free@example.com' },
    locals: { owner: 2, patreon: false, subscriber: false },
  } as unknown as ReturnType<typeof useUserLocals>['data'];

  function setSignedIn() {
    mockUseUserLocals.mockReturnValue({
      data: freeSignedInData,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi
        .fn()
        .mockResolvedValue({ status: 'success', data: freeSignedInData }),
    } as unknown as ReturnType<typeof useUserLocals>);
  }

  const deckResponse = (headers: Record<string, string>) => ({
    redirected: false,
    status: 200,
    headers: new Headers({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="deck.apkg"',
      ...headers,
    }),
    blob: () => Promise.resolve(new Blob(['fake'])),
  });

  async function uploadSections(container: HTMLElement) {
    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(fileInput, 'files', {
      value: [new File(['x'], 'sections.zip')],
      configurable: true,
    });
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
  }

  beforeEach(() => {
    vi.mocked(track).mockClear();
    mockUseCardUsage.mockReturnValue(null);
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
      getUploads: vi.fn().mockResolvedValue([]),
      getCheckoutPrices: vi.fn().mockResolvedValue(null),
      getHeldDeck: vi.fn().mockResolvedValue(null),
    } as unknown as ReturnType<typeof get2ankiApi>);
    setSignedIn();
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
  });

  afterEach(() => {
    mockUseUserLocals.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    mockUseCardUsage.mockReset();
    mockUseCardUsage.mockReturnValue(null);
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
      getUploads: vi.fn().mockResolvedValue([]),
      getCheckoutPrices: vi.fn().mockResolvedValue(null),
    } as unknown as ReturnType<typeof get2ankiApi>);
    vi.unstubAllGlobals();
    localStorage.removeItem('promote-nested-toggles');
    localStorage.removeItem('claude-ai-flashcards');
    clearPassToken();
  });

  it('sends the same file again for the signed-in account that uploaded it', async () => {
    localStorage.setItem('claude-ai-flashcards', 'true');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        deckResponse({
          'X-Card-Count': '2',
          'X-Upload-Owner': '2',
          'X-Folded-Toggle-Count': '4',
        })
      )
      .mockResolvedValueOnce(
        deckResponse({ 'X-Card-Count': '6', 'X-Upload-Owner': '2' })
      );
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadSections(container);

    await act(async () => {
      (
        await screen.findByRole('button', {
          name: 'Make cards from the inner toggles too',
        })
      ).click();
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const sent = (fetchMock.mock.calls[1] as [string, RequestInit])[1]
      .body as FormData;
    expect(sent.get('promote-nested-toggles')).toBe('true');
    expect((sent.get('pakker') as File).name).toBe('sections.zip');
    expect(sent.get('claude-ai-flashcards')).toBe('false');
  });

  const limitLine = /The new deck counts toward your monthly card limit\./;

  function sectionsThenDeck(second: () => Promise<unknown>) {
    return vi
      .fn()
      .mockResolvedValueOnce(
        deckResponse({
          'X-Card-Count': '2',
          'X-Upload-Owner': '2',
          'X-Folded-Toggle-Count': '4',
        })
      )
      .mockImplementationOnce(second);
  }

  async function clickPromote() {
    await act(async () => {
      (
        await screen.findByRole('button', {
          name: 'Make cards from the inner toggles too',
        })
      ).click();
    });
  }

  it('says the new deck counts toward a free account card limit', async () => {
    mockUseCardUsage.mockReturnValue({
      cards_used: 10,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    vi.stubGlobal(
      'fetch',
      sectionsThenDeck(() =>
        Promise.resolve(deckResponse({ 'X-Card-Count': '6' }))
      )
    );
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadSections(container);

    expect(await screen.findByText(limitLine)).toBeInTheDocument();
  });

  it('resends for a paying account without a card limit line', async () => {
    const payingData = {
      user: { id: 2, email: 'paying@example.com' },
      locals: { owner: 2, patreon: false, subscriber: true },
    } as unknown as ReturnType<typeof useUserLocals>['data'];
    mockUseUserLocals.mockReturnValue({
      data: payingData,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi
        .fn()
        .mockResolvedValue({ status: 'success', data: payingData }),
    } as unknown as ReturnType<typeof useUserLocals>);
    mockUseCardUsage.mockReturnValue({
      cards_used: 900,
      cards_limit: 100,
      unlimited: true,
      loading: false,
    });
    const fetchMock = sectionsThenDeck(() =>
      Promise.resolve(
        deckResponse({ 'X-Card-Count': '6', 'X-Upload-Owner': '2' })
      )
    );
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadSections(container);
    await screen.findByRole('button', {
      name: 'Make cards from the inner toggles too',
    });
    expect(screen.queryByText(limitLine)).toBeNull();

    await clickPromote();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const sent = (fetchMock.mock.calls[1] as [string, RequestInit])[1]
      .body as FormData;
    expect(sent.get('promote-nested-toggles')).toBe('true');
  });

  it('shows the partial-deck offer when the resend goes over the monthly limit', async () => {
    vi.stubGlobal(
      'fetch',
      sectionsThenDeck(() =>
        Promise.resolve(
          deckResponse({
            'X-Card-Count': '3',
            'X-Upload-Owner': '2',
            'X-Cards-Held-Back': '3',
            'X-Held-For-Plan': '1',
            'X-Folded-Toggle-Count': '2',
          })
        )
      )
    );
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadSections(container);

    await clickPromote();

    await waitFor(() =>
      expect(
        screen.queryByRole('button', {
          name: 'Make cards from the inner toggles too',
        })
      ).toBeNull()
    );
    expect(screen.queryByText(/toggles were inside other toggles/)).toBeNull();
    expect(
      await screen.findByRole('button', { name: 'Make another deck' })
    ).toBeInTheDocument();
  });

  it('hides the offer once a lost resend is recovered from My decks', async () => {
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
      getCheckoutPrices: vi.fn().mockResolvedValue(null),
      getHeldDeck: vi.fn().mockResolvedValue(null),
      getUploads: vi.fn().mockResolvedValue([
        {
          id: '9',
          size_mb: 1,
          owner: 2,
          key: 'promoted-key',
          filename: 'sections',
          object_id: 'obj-9',
          created_at: new Date(Date.now() + 1000).toISOString(),
          source: null,
        },
      ]),
    } as unknown as ReturnType<typeof get2ankiApi>);
    vi.stubGlobal(
      'fetch',
      sectionsThenDeck(() => Promise.reject(new TypeError('Failed to fetch')))
    );
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadSections(container);

    await clickPromote();

    const link = await screen.findByRole('link', { name: 'Download deck' });
    expect(link).toHaveAttribute('href', '/api/download/u/promoted-key');
    expect(screen.queryByText(/toggles were inside other toggles/)).toBeNull();
  });

  it('stays out of the way when the deck used up the rest of the month', async () => {
    let used = 90;
    mockUseCardUsage.mockImplementation(() => ({
      cards_used: used,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    }));
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => {
        used = 100;
        return Promise.resolve(
          deckResponse({
            'X-Card-Count': '10',
            'X-Upload-Owner': '2',
            'X-Folded-Toggle-Count': '4',
          })
        );
      })
    );
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadSections(container);

    await screen.findByRole('button', { name: 'Make another deck' });
    expect(screen.queryByText(/toggles were inside other toggles/)).toBeNull();
  });

  function setPayingWithFeatures(features: Record<string, boolean>) {
    const data = {
      user: { id: 2, email: 'paying@example.com' },
      locals: { owner: 2, patreon: false, subscriber: true },
      features,
    } as unknown as ReturnType<typeof useUserLocals>['data'];
    mockUseUserLocals.mockReturnValue({
      data,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn().mockResolvedValue({ status: 'success', data }),
    } as unknown as ReturnType<typeof useUserLocals>);
  }

  function routeFetch(deckHeaders: Record<string, string>) {
    return vi.fn((url: string) =>
      Promise.resolve(
        url === '/api/ai/credits'
          ? new Response(
              JSON.stringify({
                credits: 1347,
                used: 153,
                allowance: 1500,
                usable: true,
                windowEnd: null,
                resets: 'pass',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          : deckResponse(deckHeaders)
      )
    );
  }

  async function uploadNamed(container: HTMLElement, name: string) {
    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(fileInput, 'files', {
      value: [new File(['x'], name)],
      configurable: true,
    });
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
    });
  }

  function uploadCalls(fetchMock: Mock) {
    return fetchMock.mock.calls.filter(
      (call) => call[0] === '/api/upload/file'
    ) as Array<[string, RequestInit]>;
  }

  it('resends the free offer on a thin deck without AI', async () => {
    setPayingWithFeatures({});
    const fetchMock = routeFetch({
      'X-Card-Count': '2',
      'X-Upload-Owner': '2',
      'X-Folded-Toggle-Count': '3',
    });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await uploadNamed(container, 'notes.html');

    const promote = await screen.findByRole('button', {
      name: 'Make cards from the inner toggles too',
    });
    await act(async () => {
      promote.click();
    });

    await waitFor(() => expect(uploadCalls(fetchMock)).toHaveLength(2));
    const sent = uploadCalls(fetchMock)[1][1].body as FormData;
    expect(sent.get('promote-nested-toggles')).toBe('true');
    expect(sent.get('claude-ai-flashcards')).toBe('false');
  });

  it('shows the free offer to a paying account with AI off on a PDF deck, with no Claude rebuild offer', async () => {
    setPayingWithFeatures({});
    localStorage.setItem('claude-ai-flashcards', 'false');
    const fetchMock = routeFetch({
      'X-Card-Count': '12',
      'X-Upload-Owner': '2',
      'X-Folded-Toggle-Count': '3',
    });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
    );
    await uploadNamed(container, 'lecture.pdf');

    const promote = await screen.findByRole('button', {
      name: 'Make cards from the inner toggles too',
    });
    expect(
      screen.queryByRole('button', { name: 'Rebuild with AI' })
    ).toBeNull();
    await act(async () => {
      promote.click();
    });

    await waitFor(() => expect(uploadCalls(fetchMock)).toHaveLength(2));
    const sent = uploadCalls(fetchMock)[1][1].body as FormData;
    expect(sent.get('promote-nested-toggles')).toBe('true');
    expect(sent.get('claude-ai-flashcards')).toBe('false');
  });

  it('links to card options when the deck came from another account', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        deckResponse({
          'X-Card-Count': '2',
          'X-Upload-Owner': '99',
          'X-Folded-Toggle-Count': '4',
        })
      )
    );
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadSections(container);

    expect(
      await screen.findByRole('link', {
        name: /in card options, then convert the file again/,
      })
    ).toHaveAttribute('href', '/card-options?returnTo=/upload');
    expect(
      screen.queryByRole('button', {
        name: 'Make cards from the inner toggles too',
      })
    ).toBeNull();
  });

  it('stays out of the way when the monthly limit held cards back', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        deckResponse({
          'X-Card-Count': '2',
          'X-Upload-Owner': '2',
          'X-Folded-Toggle-Count': '4',
          'X-Cards-Held-Back': '5',
          'X-Held-For-Plan': '1',
        })
      )
    );
    const { container } = renderUploadForm(
      <UploadForm setErrorMessage={vi.fn()} />
    );
    await uploadSections(container);

    await screen.findByRole('button', { name: 'Make another deck' });
    expect(screen.queryByText(/toggles were inside other toggles/)).toBeNull();
    expect(track).not.toHaveBeenCalledWith(
      'folded_toggles_notice_shown',
      expect.anything()
    );
  });

  it('offers a card options link after a Dropbox upload, whose bytes the page never holds', async () => {
    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    (window as unknown as { Dropbox?: unknown }).Dropbox = {
      choose: ({ success }: { success: (files: unknown[]) => void }) => {
        success([
          {
            id: 'id:3',
            name: 'sections.zip',
            bytes: 100,
            icon: 'page',
            isDir: false,
            link: 'https://dl.dropboxusercontent.com/x/sections.zip',
            linkType: 'direct',
          },
        ]);
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        deckResponse({
          'X-Card-Count': '2',
          'X-Upload-Owner': '2',
          'X-Folded-Toggle-Count': '3',
        })
      )
    );
    try {
      const { container } = renderUploadForm(
        <UploadForm setErrorMessage={vi.fn()} />
      );
      const button = container.querySelector(
        'button[aria-label="Choose from Dropbox"]'
      ) as HTMLButtonElement;
      await act(async () => {
        button.click();
      });

      expect(
        await screen.findByRole('link', {
          name: /in card options, then convert the file again/,
        })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', {
          name: 'Make cards from the inner toggles too',
        })
      ).toBeNull();
    } finally {
      delete (window as unknown as { Dropbox?: unknown }).Dropbox;
      process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
    }
  });
});
