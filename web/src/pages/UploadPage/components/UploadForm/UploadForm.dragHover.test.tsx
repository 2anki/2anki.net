import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import UploadForm from './UploadForm';
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { useCardUsage } from '../../../../lib/hooks/useCardUsage';
import { clearPassToken } from '../../../../lib/anonymousPass';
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

const signedInFree = {
  user: { id: 1 },
  locals: { owner: 1, patreon: false, subscriber: false },
  features: {},
} as unknown as ReturnType<typeof useUserLocals>['data'];

const DROP_PROMPT = 'Drop your files here';
const DRAG_PROMPT = 'Drop it right here';

class FakeDataTransfer {
  files: File[] = [];
  items = { add: (file: File) => this.files.push(file) };
}

function formTree(hidden: boolean): ReactNode {
  return (
    <MemoryRouter>
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <div hidden={hidden} data-testid="form-holder">
          <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
        </div>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

function renderForm(hidden = false) {
  const view = render(formTree(hidden));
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

function localPanel(container: HTMLElement): HTMLElement {
  const panel = container.querySelector<HTMLElement>('#upload-panel-local');
  if (panel == null) throw new Error('local drop zone not rendered');
  return panel;
}

async function dragThenDrop(files: File[]) {
  fireEvent.dragEnter(document.body);
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: { items: [], files },
  });
  await act(async () => {
    document.body.dispatchEvent(event);
  });
}

function failUploads() {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      Promise.resolve(
        url === '/api/upload/file'
          ? new Response(JSON.stringify({ message: 'The upload failed.' }), {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            })
          : new Response(null, { status: 204 })
      )
    )
  );
}

beforeEach(() => {
  resetPendingUploadStoreForTests();
  resetLastDeckStoreForTests();
  globalThis.localStorage.clear();
  vi.stubGlobal('DataTransfer', FakeDataTransfer);
  vi.mocked(useUserLocals).mockReturnValue({
    data: signedInFree,
    isLoading: false,
    error: null,
    isError: false,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useUserLocals>);
  vi.mocked(useCardUsage).mockReturnValue(null);
});

afterEach(() => {
  clearPassToken();
  vi.unstubAllGlobals();
});

describe('the drop zone after a file is dragged in and dropped', () => {
  it('shows the idle prompt and Choose files with no drag highlight once a dropped file comes back to the idle zone', async () => {
    failUploads();
    const { container } = renderForm();

    await dragThenDrop([new File(['x'], 'lecture.pdf')]);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    const panel = localPanel(container);
    expect(within(panel).getByText(DROP_PROMPT)).toBeVisible();
    expect(within(panel).getByText('Choose files')).toBeVisible();
    expect(within(panel).queryByText(DRAG_PROMPT)).toBeNull();
    expect(panel.className).not.toMatch(/dropZoneActive/);
  });

  it('leaves the monthly limit wall without the drag highlight after a drop on it', async () => {
    vi.mocked(useCardUsage).mockReturnValue({
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    } as ReturnType<typeof useCardUsage>);
    const { container } = renderForm();
    expect(localPanel(container).className).toMatch(/dropZoneLimitWall/);

    await dragThenDrop([new File(['x'], 'lecture.pdf')]);

    expect(localPanel(container).className).toMatch(/dropZoneLimitWall/);
    expect(localPanel(container).className).not.toMatch(/dropZoneActive/);
  });

  it('leaves the wrong-file guardrail without the drag highlight after a dropped shortcut file', async () => {
    const { container } = renderForm();

    await dragThenDrop([new File(['x'], 'Biology.lnk')]);

    await waitFor(() =>
      expect(
        within(localPanel(container)).getByRole('button', {
          name: 'Pick a different file',
        })
      ).toBeInTheDocument()
    );
    expect(localPanel(container).className).not.toMatch(/dropZoneActive/);
  });

  it('shows the idle prompt with no drag highlight when a form hidden during the drop is shown again', async () => {
    const view = renderForm(true);

    await dragThenDrop([]);
    view.rerender(formTree(false));

    const panel = localPanel(view.container);
    expect(within(panel).getByText(DROP_PROMPT)).toBeVisible();
    expect(within(panel).getByText('Choose files')).toBeVisible();
    expect(panel.className).not.toMatch(/dropZoneActive/);
  });

  it.each([
    ['Dropbox', '#upload-panel-dropbox'],
    ['Google Drive', '#upload-panel-google-drive'],
  ])(
    'leaves the %s panel without the drag highlight after a drop with no files',
    async (source, panelSelector) => {
      const previous = {
        dropbox: process.env.REACT_APP_DROPBOX_APP_KEY,
        googleClient: process.env.REACT_APP_GOOGLE_CLIENT_ID,
        googleKey: process.env.REACT_APP_GOOGLE_API_KEY,
      };
      process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
      process.env.REACT_APP_GOOGLE_CLIENT_ID = 'test-client';
      process.env.REACT_APP_GOOGLE_API_KEY = 'AIza' + 'fake-key';
      try {
        const { container } = renderForm();
        fireEvent.click(screen.getByRole('button', { name: source }));
        const panel = container.querySelector<HTMLElement>(panelSelector);
        expect(panel).toHaveAttribute('aria-hidden', 'false');

        await dragThenDrop([]);

        expect(panel?.className).not.toMatch(/dropZoneActive/);
      } finally {
        process.env.REACT_APP_DROPBOX_APP_KEY = previous.dropbox;
        process.env.REACT_APP_GOOGLE_CLIENT_ID = previous.googleClient;
        process.env.REACT_APP_GOOGLE_API_KEY = previous.googleKey;
      }
    }
  );

  it('keeps the touch-sized Choose files mounted and out of sight while a file is dragged over the page', () => {
    const { container } = renderForm();
    const choose = within(localPanel(container)).getByText('Choose files');
    expect(choose.className).toMatch(/touchChoose/);

    fireEvent.dragEnter(document.body);

    expect(choose).toBeInTheDocument();
    expect(choose).not.toBeVisible();
    expect(within(localPanel(container)).getByText(DRAG_PROMPT)).toBeVisible();
  });
});
