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
import { track } from '../../../../lib/analytics/track';
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import UploadForm from './UploadForm';
import { resetPendingUploadStoreForTests } from '../../../../lib/upload/pendingUpload';
import { resetLastDeckStoreForTests } from '../../../../lib/upload/lastDeck';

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
    getCheckoutPrices: vi.fn().mockResolvedValue(null),
  })),
}));

vi.mock('../../../../lib/hooks/useCardUsage', () => ({
  useCardUsage: vi.fn(() => null),
  CARD_USAGE_QUERY_KEY: ['cardUsage'],
}));

vi.mock('../../../../lib/hooks/usePassPrices', () => ({
  usePassPrices: () => ({ '24h': '$6', '7d': '$12', '120d': '$29' }),
}));

const mockUseUserLocals = vi.mocked(useUserLocals);
const trackMock = vi.mocked(track);

type Account = 'anon' | 'paying';

function answerAs(account: Account) {
  const data =
    account === 'anon'
      ? { user: { email_verified: false }, locals: {} }
      : {
          user: { id: 7, email_verified: true },
          locals: { subscriber: true },
        };
  mockUseUserLocals.mockReturnValue({
    data,
    isLoading: false,
    error: null,
    isError: false,
    refetch: vi.fn().mockResolvedValue({ status: 'success', data }),
  } as unknown as ReturnType<typeof useUserLocals>);
}

function noTogglesResponse() {
  const body = {
    code: 'empty_export',
    message: 'No cards were found in this file.',
    filename: 'notes.txt',
    docsLink: '/documentation/help/common-problems',
    empty_reason: 'no_toggles',
  };
  return {
    redirected: false,
    status: 400,
    clone: () => ({ json: () => Promise.resolve(body) }),
    text: () => Promise.resolve(JSON.stringify(body)),
    headers: new Headers({ 'Content-Type': 'application/json' }),
  };
}

function renderForm() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

async function submitProseTxt(container: HTMLElement) {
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
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

function eventsNamed(name: string) {
  return trackMock.mock.calls.filter(([event]) => event === name);
}

describe('AI rescue events on a prose .txt empty state', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
    globalThis.localStorage.removeItem('claude-ai-flashcards');
    resetPendingUploadStoreForTests();
    resetLastDeckStoreForTests();
    trackMock.mockClear();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(noTogglesResponse()));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('records the offer as shown to a paying user', async () => {
    answerAs('paying');
    const { container } = renderForm();
    await submitProseTxt(container);
    await screen.findByRole('button', { name: 'Make cards with AI' });
    expect(eventsNamed('upload_ai_rescue_shown')).toEqual([
      ['upload_ai_rescue_shown', { state: 'paying' }],
    ]);
  });

  it('records the click on Make cards with AI', async () => {
    answerAs('paying');
    const { container } = renderForm();
    await submitProseTxt(container);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Make cards with AI' })
    );
    await waitFor(() =>
      expect(eventsNamed('upload_ai_rescue_clicked')).toEqual([
        ['upload_ai_rescue_clicked', { state: 'paying' }],
      ])
    );
  });

  it('records the upgrade offer as shown to an anon user', async () => {
    answerAs('anon');
    const { container } = renderForm();
    await submitProseTxt(container);
    await screen.findByRole('link', {
      name: i18n.t('upload.form.aiRescueUpgrade'),
    });
    expect(eventsNamed('upload_ai_rescue_shown')).toEqual([
      ['upload_ai_rescue_shown', { state: 'anon' }],
    ]);
  });
});
