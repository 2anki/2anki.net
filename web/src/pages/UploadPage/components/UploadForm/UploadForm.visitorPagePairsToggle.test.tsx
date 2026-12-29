import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import UploadForm from './UploadForm';
import { CardOptionsForm } from '../../../../components/CardOptionsForm/CardOptionsForm';
import CardOption from '../../../../lib/data_layer/model/CardOption';
import { syncLocalStorage } from '../../../../lib/data_layer/syncLocalStorage';
import { cancelPendingSync } from '../../../../lib/data_layer/userPreferencesSync';
import { resetPendingUploadStoreForTests } from '../../../../lib/upload/pendingUpload';
import { resetLastDeckStoreForTests } from '../../../../lib/upload/lastDeck';

vi.mock('./helpers/sendUpload');

vi.mock('../../../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

const visitorWithoutAccount = {
  user: null,
  locals: { owner: 0, patreon: false, subscriber: false },
  features: {},
};

vi.mock('../../../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: visitorWithoutAccount,
    isLoading: false,
    error: null,
    isError: false,
    refetch: vi.fn().mockResolvedValue({
      data: visitorWithoutAccount,
      status: 'success',
      isError: false,
    }),
  }),
}));

const mockResetUserCardOptions = vi.fn();

vi.mock('../../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    resetUserCardOptions: mockResetUserCardOptions,
    deleteSettings: vi.fn().mockResolvedValue(undefined),
    saveSettings: vi.fn().mockResolvedValue(undefined),
    getSettings: vi.fn().mockResolvedValue({}),
    startPassCheckout: vi.fn(),
    getUploads: vi.fn().mockResolvedValue([]),
    getHeldDeck: vi.fn().mockResolvedValue(null),
    getCheckoutPrices: vi.fn().mockResolvedValue(null),
  }),
}));

const pagePairsOption = new CardOption(
  'pdf-page-pairs',
  'Two pages make one card',
  'Every 2 pages become one image card.',
  false
);

vi.mock('../../../../lib/backend/getSettingsCardOptions', () => ({
  getSettingsCardOptions: async () => {
    syncLocalStorage([pagePairsOption]);
    return [pagePairsOption];
  },
}));

vi.mock('../../../../lib/backend/templates', () => ({
  getUserTemplates: vi.fn().mockResolvedValue({ templates: [], hiddenIds: [] }),
  getOfficialNoteTypes: vi.fn().mockResolvedValue([]),
  getDefaultNoteTypes: vi.fn().mockResolvedValue([]),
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

function withProviders(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return (
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>
    </MemoryRouter>
  );
}

function renderVisitorCardOptions() {
  return render(
    withProviders(
      <CardOptionsForm pageId={null} isLoggedIn={false} setError={vi.fn()} />
    )
  );
}

async function findPagePairsToggle() {
  return screen.findByRole('checkbox', { name: 'Two pages make one card' });
}

async function uploadTextlessPdf(): Promise<string | null> {
  const fetchMock = vi.fn().mockResolvedValue({
    redirected: false,
    status: 200,
    headers: new Headers({
      'Content-Type': 'application/octet-stream',
      'File-Name': encodeURIComponent('scan.apkg'),
      'X-Card-Count': '7',
    }),
    blob: () => Promise.resolve(new Blob(['apkg'])),
  });
  vi.stubGlobal('fetch', fetchMock);
  const { container } = render(
    withProviders(<UploadForm setErrorMessage={vi.fn()} />)
  );
  const fileInput = container.querySelector(
    'input[type="file"]'
  ) as HTMLInputElement;
  Object.defineProperty(fileInput, 'files', {
    value: [new File(['x'], 'slides.pdf', { type: 'application/pdf' })],
    configurable: true,
  });
  fileInput.removeAttribute('required');
  const form = container.querySelector('form')!;
  await act(async () => {
    form.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true })
    );
  });
  const uploadCall = fetchMock.mock.calls.find(
    ([url]) => url === '/api/upload/file'
  );
  const body = uploadCall?.[1]?.body as FormData | undefined;
  return (body?.get('pdf-fallback') as string | null) ?? null;
}

describe('a visitor without an account sets page pairs in the card options', () => {
  beforeEach(() => {
    resetPendingUploadStoreForTests();
    resetLastDeckStoreForTests();
    globalThis.localStorage.clear();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    globalThis.localStorage.setItem('pdf-page-pairs', 'true');
  });

  afterEach(() => {
    cancelPendingSync();
    vi.unstubAllGlobals();
    globalThis.localStorage.clear();
  });

  it('makes one card per page after the visitor unticks two pages make one card', async () => {
    const options = renderVisitorCardOptions();
    const toggle = await findPagePairsToggle();
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    options.unmount();

    expect(await uploadTextlessPdf()).toBe('single');
  });

  it('makes two pages per card again after the visitor resets to defaults', async () => {
    const options = renderVisitorCardOptions();
    const toggle = await findPagePairsToggle();
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    await screen.findByRole('checkbox', {
      name: 'Two pages make one card',
      checked: false,
    });
    options.unmount();

    expect(await uploadTextlessPdf()).toBe('pairs');
  });
});
