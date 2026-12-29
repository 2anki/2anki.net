import { act, fireEvent, render, screen, within } from '@testing-library/react';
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
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { mockDevice } from '../../../../test/mockDevice';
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

type PickedDriveFile = { name: string; mimeType: string };

function stubGoogleDrivePicked(picked: PickedDriveFile[]) {
  (window as unknown as { gapi: unknown }).gapi = {
    load: (_lib: string, cb: () => void) => cb(),
  };
  (window as unknown as { google: unknown }).google = {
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
              docs: picked.map((file, index) => ({
                id: `d${index}`,
                name: file.name,
                mimeType: file.mimeType,
                iconUrl: '',
                url: '',
                sizeBytes: 1000,
              })),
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

function stubDriveRefusal(status: number, body: object): Mock {
  const fetchMock = vi.fn((url: string) =>
    url === '/api/upload/google_drive'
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

async function chooseFromDrive(container: HTMLElement) {
  fireEvent.click(
    within(container).getByRole('button', { name: 'Google Drive' })
  );
  const driveButton = await screen.findByRole('button', {
    name: 'Choose from Google Drive',
  });
  await act(async () => {
    fireEvent.click(driveButton);
  });
}

const drivesSent = (fetchMock: Mock) =>
  fetchMock.mock.calls.filter(([url]) => url === '/api/upload/google_drive');

const PDF = { name: 'lecture.pdf', mimeType: 'application/pdf' };
const PPTX = {
  name: 'slides.pptx',
  mimeType:
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

describe('UploadForm when the server refuses a Google Drive import as too large', () => {
  const previousClient = process.env.REACT_APP_GOOGLE_CLIENT_ID;
  const previousKey = process.env.REACT_APP_GOOGLE_API_KEY;

  beforeEach(() => {
    process.env.REACT_APP_GOOGLE_CLIENT_ID = 'test-client';
    process.env.REACT_APP_GOOGLE_API_KEY = 'AIza' + 'fake-test-key';
    resetPendingUploadStoreForTests();
    resetLastDeckStoreForTests();
    globalThis.localStorage.clear();
    vi.stubGlobal('scrollTo', vi.fn());
    vi.mocked(useUserLocals).mockReturnValue({
      data: signedInFree,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi
        .fn()
        .mockResolvedValue({ status: 'success', data: signedInFree }),
    } as unknown as ReturnType<typeof useUserLocals>);
  });

  afterEach(() => {
    process.env.REACT_APP_GOOGLE_CLIENT_ID = previousClient;
    process.env.REACT_APP_GOOGLE_API_KEY = previousKey;
    delete (window as unknown as { gapi?: unknown }).gapi;
    delete (window as unknown as { google?: unknown }).google;
    vi.unstubAllGlobals();
  });

  it.each([
    ['one PDF', [PDF], 'Split the PDF into smaller parts and upload each one.'],
    [
      'two files',
      [PDF, PPTX],
      'Split it into smaller files and convert each one separately.',
    ],
  ])(
    'gives a 413 on %s the oversized-upload step',
    async (_label, picked, step) => {
      stubGoogleDrivePicked(picked);
      const fetchMock = stubDriveRefusal(413, {
        code: 'too_large',
        message: 'Upload failed.',
      });
      const { container } = renderForm();

      await chooseFromDrive(container);

      expect(
        await screen.findByText(
          `This file is too large to convert in one go. ${step}`
        )
      ).toBeInTheDocument();
      expect(drivesSent(fetchMock)).toHaveLength(1);
    }
  );

  it('points an iPhone visitor at the app on a Drive 413', async () => {
    const restoreDevice = mockDevice('iphone');
    try {
      stubGoogleDrivePicked([PDF]);
      stubDriveRefusal(413, { code: 'too_large', message: 'Upload failed.' });
      const { container } = renderForm();

      await chooseFromDrive(container);

      expect(
        await screen.findByRole('link', {
          name: 'On iPhone or iPad? The 2anki app converts Markdown, PDF, and Notion exports on your device, with nothing to upload',
        })
      ).toHaveAttribute('href', '/app/');
    } finally {
      restoreDevice();
    }
  });

  it('gives a PowerPoint that unpacks past the limit the PowerPoint step', async () => {
    stubGoogleDrivePicked([PPTX]);
    stubDriveRefusal(400, {
      code: 'zip_too_large',
      message:
        'This upload is too large to process — it decompresses to over 2.0 GB. Split it into smaller uploads and try again.',
    });
    const { container } = renderForm();

    await chooseFromDrive(container);

    expect(
      await screen.findByText(
        'This upload is too large to process. Split the presentation into smaller files with fewer slides each, or compress its pictures, then upload again.'
      )
    ).toBeInTheDocument();
  });
});
