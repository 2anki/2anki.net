import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import UploadForm from './UploadForm';
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { useCardUsage } from '../../../../lib/hooks/useCardUsage';
import { AI_CREDITS_QUERY_KEY } from '../../../../lib/hooks/useAiCredits';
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
const USER_ID = 8;

function renderAtLimitWithCredits(payUploads: boolean) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData([...AI_CREDITS_QUERY_KEY, USER_ID], {
    credits: 250,
    used: 0,
    allowance: 0,
    usable: false,
    boughtCreditsPayUploads: payUploads,
    windowEnd: '2099-02-18T00:00:00.000Z',
    resets: 'pass',
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <UploadForm setErrorMessage={vi.fn()} aiOn />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe('UploadForm in an in-app browser at the monthly limit in the Claude mode', () => {
  let restoreDevice = () => {};

  beforeEach(() => {
    forgetNoticesShownThisLoad();
    resetPendingUploadStoreForTests();
    restoreDevice = mockDevice('instagramIphone');
    vi.mocked(useUserLocals).mockReturnValue({
      data: {
        user: { id: USER_ID },
        locals: { owner: USER_ID },
        features: {},
      },
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    vi.mocked(useCardUsage).mockReturnValue({
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    } as ReturnType<typeof useCardUsage>);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status: 204 })))
    );
  });

  afterEach(() => {
    restoreDevice();
    vi.unstubAllGlobals();
  });

  it('shows the notice when bought credits lift the wall, since a file can be chosen', () => {
    renderAtLimitWithCredits(true);

    expect(
      screen.queryByText("You've used all 100 cards this month")
    ).not.toBeInTheDocument();
    expect(screen.getByText(UPLOAD_NOTICE)).toBeInTheDocument();
  });

  it('keeps the notice off when the credits do not pay for the next upload', () => {
    const { container } = renderAtLimitWithCredits(false);

    expect(container.querySelector('#upload-panel-local')?.className).toMatch(
      /dropZoneLimitWall/
    );
    expect(screen.queryByText(UPLOAD_NOTICE)).not.toBeInTheDocument();
  });
});
