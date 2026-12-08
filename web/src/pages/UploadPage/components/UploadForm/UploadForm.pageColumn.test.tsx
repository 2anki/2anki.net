import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { useCardUsage } from '../../../../lib/hooks/useCardUsage';
import UploadForm from './UploadForm';
import formStyles from './UploadForm.module.css';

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
    getHeldDeck: vi.fn().mockResolvedValue(null),
  })),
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

const CSS = readFileSync(join(__dirname, 'UploadForm.module.css'), 'utf8');
const TOUCH_MEDIA = '@media (hover: none) and (pointer: coarse)';

function setLocals(user: { id: number } | null) {
  vi.mocked(useUserLocals).mockReturnValue({
    data: { user, locals: {} },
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

async function submit(container: HTMLElement) {
  const form = container.querySelector('form');
  if (form == null) throw new Error('upload form not rendered');
  await act(async () => {
    form.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true })
    );
  });
}

function ruleBody(css: string, selector: string): string | undefined {
  const escaped = selector.replaceAll('.', String.raw`\.`);
  return new RegExp(String.raw`(?:^|\n)\s*${escaped}\s*\{([^}]*)\}`).exec(
    css
  )?.[1];
}

function mediaBlock(css: string, media: string): string {
  const start = css.indexOf(`${media} {`);
  if (start === -1) throw new Error(`no ${media} block`);
  const end = css.indexOf('\n}\n', start);
  return css.slice(start, end);
}

function withCloudKeys(
  keys: { dropbox?: string; googleClient?: string; googleKey?: string },
  run: () => void | Promise<void>
) {
  const previous = {
    dropbox: process.env.REACT_APP_DROPBOX_APP_KEY,
    googleClient: process.env.REACT_APP_GOOGLE_CLIENT_ID,
    googleKey: process.env.REACT_APP_GOOGLE_API_KEY,
  };
  process.env.REACT_APP_DROPBOX_APP_KEY = keys.dropbox ?? '';
  process.env.REACT_APP_GOOGLE_CLIENT_ID = keys.googleClient ?? '';
  process.env.REACT_APP_GOOGLE_API_KEY = keys.googleKey ?? '';
  const restore = () => {
    process.env.REACT_APP_DROPBOX_APP_KEY = previous.dropbox;
    process.env.REACT_APP_GOOGLE_CLIENT_ID = previous.googleClient;
    process.env.REACT_APP_GOOGLE_API_KEY = previous.googleKey;
  };
  return Promise.resolve(run()).finally(restore);
}

const GOOGLE = { googleClient: 'test-client', googleKey: 'AIza' + 'fake-key' };

describe('the idle drop zone class', () => {
  beforeEach(() => {
    setLocals(null);
    vi.mocked(useCardUsage).mockReturnValue(null);
  });

  afterEach(() => {
    vi.mocked(useUserLocals).mockReset();
    vi.unstubAllGlobals();
  });

  it('marks the idle drop zone with the idle class', () => {
    const { container } = renderUploadForm();

    expect(localPanel(container).className).toMatch(/dropZoneIdle/);
    expect(localPanel(container)).toHaveClass(formStyles.dropZone);
  });

  it('keeps the idle class off the monthly limit wall', () => {
    setLocals({ id: 7 });
    vi.mocked(useCardUsage).mockReturnValue({
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    } as ReturnType<typeof useCardUsage>);
    const { container } = renderUploadForm();

    expect(localPanel(container).className).toMatch(/dropZoneLimitWall/);
    expect(localPanel(container).className).not.toMatch(/dropZoneIdle/);
  });

  it('keeps the idle class off the converting view', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {}))
    );
    const { container } = renderUploadForm();
    await submit(container);

    expect(localPanel(container).className).toMatch(/dropZoneConverting/);
    expect(localPanel(container).className).not.toMatch(/dropZoneIdle/);
  });

  it('keeps the idle class off the success view', async () => {
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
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
    const { container } = renderUploadForm();
    await submit(container);

    await waitFor(() =>
      expect(localPanel(container).className).toMatch(/dropZoneSuccess/)
    );
    expect(localPanel(container).className).not.toMatch(/dropZoneIdle/);
  });

  it('keeps the idle class off the error view', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    const { container } = renderUploadForm();
    await submit(container);

    await waitFor(() =>
      expect(localPanel(container).className).toMatch(/dropZoneError/)
    );
    expect(localPanel(container).className).not.toMatch(/dropZoneIdle/);
  });

  it('keeps the idle class off the sign-up gate for a held deck', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: () =>
          Promise.resolve({
            kind: 'held',
            cardCount: 21,
            cardsHeldBack: 13,
            totalCards: 34,
          }),
      })
    );
    const { container } = renderUploadForm();
    await submit(container);

    await waitFor(() =>
      expect(
        container.querySelector('[class*="dropZoneLocked"]')
      ).not.toBeNull()
    );
    expect(container.querySelector('[class*="dropZoneIdle"]')).toBeNull();
  });

  it('gives the idle class its own height and leaves the base drop zone box alone', () => {
    expect(ruleBody(CSS, '.dropZoneIdle')).toMatch(/min-height:\s*320px/);
    expect(ruleBody(CSS, '.dropZone')).toMatch(/min-height:\s*420px/);
    expect(CSS).toMatch(
      /@media \(max-width: 600px\)\s*\{\s*\.dropZoneIdle\s*\{[^}]*min-height:\s*auto/
    );
  });
});

describe('the space under the drop zone', () => {
  beforeEach(() => {
    setLocals(null);
    vi.mocked(useCardUsage).mockReturnValue(null);
  });

  afterEach(() => {
    vi.mocked(useUserLocals).mockReset();
  });

  it('takes the hidden submit button out of the flow so it adds no empty line under the drop zone', () => {
    const { container } = renderUploadForm();
    const trigger = container.querySelector('form button[type="submit"]');

    expect(trigger).toHaveClass(formStyles.submitTrigger);
    expect(trigger?.className).toMatch(/submitTrigger/);
    expect(ruleBody(CSS, '.submitTrigger')).toMatch(/position:\s*absolute/);
  });
});

describe('the Dropbox and Google Drive buttons', () => {
  beforeEach(() => {
    setLocals(null);
    vi.mocked(useCardUsage).mockReturnValue(null);
  });

  afterEach(() => {
    vi.mocked(useUserLocals).mockReset();
  });

  it('shows no "or" divider above them', () =>
    withCloudKeys({ dropbox: 'test-key', ...GOOGLE }, () => {
      const { container } = renderUploadForm();
      const group = within(container).getByRole('group', {
        name: 'Other upload sources',
      });

      expect(group.parentElement?.textContent).not.toMatch(/^or/i);
      expect(
        container.querySelector('[class*="divider"]')
      ).not.toBeInTheDocument();
    }));

  it('leaves out the Dropbox button when Dropbox is not configured', () =>
    withCloudKeys(GOOGLE, () => {
      const { container } = renderUploadForm();

      expect(
        within(container).queryByRole('button', { name: 'Dropbox' })
      ).not.toBeInTheDocument();
      expect(
        within(container).getByRole('button', { name: 'Google Drive' })
      ).toBeEnabled();
    }));

  it('leaves out the Google Drive button when Drive is not configured', () =>
    withCloudKeys({ dropbox: 'test-key' }, () => {
      const { container } = renderUploadForm();

      expect(
        within(container).queryByRole('button', { name: 'Google Drive' })
      ).not.toBeInTheDocument();
      expect(
        within(container).getByRole('button', { name: 'Dropbox' })
      ).toBeEnabled();
    }));

  it('renders no row at all when neither service is configured', () =>
    withCloudKeys({}, () => {
      const { container } = renderUploadForm();

      expect(
        within(container).queryByRole('group', {
          name: 'Other upload sources',
        })
      ).not.toBeInTheDocument();
      expect(container.querySelector('[class*="chipsRow"]')).toBeNull();
    }));

  it('still opens the Dropbox panel from a configured button', () =>
    withCloudKeys({ dropbox: 'test-key' }, () => {
      const { container } = renderUploadForm();
      const panel = container.querySelector('#upload-panel-dropbox');

      expect(panel).toHaveAttribute('aria-hidden', 'true');
      fireEvent.click(
        within(container).getByRole('button', { name: 'Dropbox' })
      );

      expect(panel).toHaveAttribute('aria-hidden', 'false');
      expect(
        within(container).getByRole('button', { name: 'Dropbox' })
      ).toHaveAttribute('aria-pressed', 'true');
    }));

  it('still opens the Google Drive panel from a configured button', () =>
    withCloudKeys(GOOGLE, () => {
      const { container } = renderUploadForm();
      fireEvent.click(
        within(container).getByRole('button', { name: 'Google Drive' })
      );

      expect(
        container.querySelector('#upload-panel-google-drive')
      ).toHaveAttribute('aria-hidden', 'false');
    }));
});

describe('the idle drop zone on a touch screen', () => {
  beforeEach(() => {
    setLocals(null);
    vi.mocked(useCardUsage).mockReturnValue(null);
  });

  afterEach(() => {
    vi.mocked(useUserLocals).mockReset();
  });

  it('marks the drop prompt and the "or" as pointer-only and the button as the touch target', () => {
    const { container } = renderUploadForm();
    const panel = within(localPanel(container));

    expect(panel.getByText('Drop your files here').className).toMatch(
      /pointerOnly/
    );
    expect(panel.getByText('or').className).toMatch(/pointerOnly/);
    expect(panel.getByText('Choose files').className).toMatch(/touchChoose/);
  });

  it('hides the pointer-only lines and widens the button to a 44px target on touch screens', () => {
    const touch = mediaBlock(CSS, TOUCH_MEDIA);

    expect(touch).toMatch(/\.pointerOnly\s*\{[^}]*display:\s*none/);
    expect(touch).toMatch(/\.touchChoose\s*\{[^}]*width:\s*100%/);
    expect(touch).toMatch(/\.touchChoose\s*\{[^}]*min-height:\s*44px/);
  });

  it('keeps "Choose files" in the input name when the pointer-only lines are hidden', () => {
    const { container } = renderUploadForm();
    const panel = localPanel(container);
    for (const line of panel.querySelectorAll<HTMLElement>(
      '[class*="pointerOnly"]'
    )) {
      line.style.display = 'none';
    }

    expect(container.querySelector('#pakker')).toHaveAccessibleName(
      /Choose files/
    );
  });
});
