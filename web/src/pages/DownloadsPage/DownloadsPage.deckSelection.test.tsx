import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type JobResponse from '@server/types/JobResponse';
import type { JobsId } from '@server/data_layer/public/Jobs';
import type UserUpload from '../../lib/interfaces/UserUpload';

const mockTrack = vi.fn();
let mockJobs: JobResponse[] = [];
let mockUploads: UserUpload[] = [];
let mockDropbox: {
  id: number;
  bytes: number;
  name: string;
  created_at: null;
}[] = [];

vi.mock('./hooks/useJobs', () => ({
  default: () => ({
    jobs: mockJobs,
    deleteJob: vi.fn(),
    restartJob: vi.fn(),
    refreshJobs: vi.fn().mockResolvedValue(undefined),
    lastFetchedAt: new Date('2026-12-29T12:00:00Z'),
    restartUi: {},
  }),
}));

vi.mock('./hooks/useUploads', () => ({
  default: () => ({
    uploads: mockUploads,
    loading: false,
    error: null,
    deleteUpload: vi.fn(),
    refreshUploads: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('./hooks/useDropboxUploads', () => ({
  default: () => ({
    uploads: mockDropbox,
    loading: false,
    error: false,
    deleteUpload: vi.fn(),
    loadMore: vi.fn(),
    hasMore: false,
  }),
}));
vi.mock('./hooks/useGoogleDriveUploads', () => ({
  default: () => ({
    uploads: [],
    loading: false,
    error: false,
    deleteUpload: vi.fn(),
    loadMore: vi.fn(),
    hasMore: false,
  }),
}));
vi.mock('./hooks/useActiveShares', () => ({ useActiveShares: () => [] }));

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: {
      locals: { patreon: false, subscriber: false },
      user: { id: 7, email: 'learner@example.com' },
    },
    isLoading: false,
  }),
}));

vi.mock('../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

import { DownloadsPage } from './DownloadsPage';

const MB = 1024 * 1024;

const buildJob = (
  id: number,
  title: string,
  overrides: Partial<JobResponse> = {}
): JobResponse => ({
  id: id as JobsId,
  owner: 'owner-1',
  object_id: `page-${id}`,
  status: 'done',
  created_at: new Date('2026-12-28T11:30:00Z'),
  last_edited_time: new Date('2026-12-28T11:30:00Z'),
  title,
  type: 'page',
  job_reason_failure: null,
  card_count: null,
  restartable: false,
  download_key: `deck-${id}.apkg`,
  upload_id: null,
  empty_back_count: 0,
  ...overrides,
});

const buildUpload = (id: number, filename: string): UserUpload => ({
  id: String(id),
  size_mb: 1,
  owner: 7,
  key: `upload-${id}.apkg`,
  filename,
  object_id: `file-${id}`,
  created_at: '2026-12-28T10:30:00Z',
  source: null,
  dropped_image_count: 0,
  image_drop_reason: null,
  empty_back_count: 0,
  cards_held_back: 0,
  skipped_ai_files: [],
});

let selectionResponse: { status: number; body: unknown } = {
  status: 200,
  body: {},
};
const selectionRequests: unknown[] = [];

const renderPage = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={['/downloads']}>
        <DownloadsPage setError={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>
  );

const bar = () => screen.getByRole('region', { name: 'Selected decks' });
const box = (deckName: string) =>
  screen.getByRole('checkbox', { name: 'Select', description: deckName });
const selectAll = () =>
  screen.getByRole('checkbox', { name: 'Select all ready decks' });

let anchorClicks: string[] = [];

beforeEach(() => {
  localStorage.clear();
  mockTrack.mockClear();
  mockJobs = [];
  mockUploads = [];
  mockDropbox = [];
  selectionRequests.length = 0;
  anchorClicks = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    anchorClicks.push(this.getAttribute('href') ?? '');
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (String(input) === '/api/download/selection') {
      selectionRequests.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(selectionResponse.body), {
        status: selectionResponse.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const body =
      String(input) === '/api/users/me/heard-about' ? { ask: false } : {};
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('DownloadsPage deck selection', () => {
  it('shows no checkboxes to someone with a single ready deck', () => {
    mockJobs = [buildJob(1, 'Biology')];
    mockUploads = [];
    renderPage();
    expect(screen.getByText('Biology')).toBeInTheDocument();
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
  });

  it('offers a checkbox on ready Notion and uploaded decks, never on failed, building or Dropbox rows', () => {
    mockJobs = [
      buildJob(1, 'Biology'),
      buildJob(2, 'Broken', { status: 'failed', download_key: null }),
      buildJob(3, 'Building', {
        status: 'step2_creating_flashcards',
        download_key: null,
      }),
    ];
    mockUploads = [buildUpload(11, 'Chemistry.apkg')];
    mockDropbox = [{ id: 5, bytes: 10, name: 'notes.html', created_at: null }];
    renderPage();
    expect(screen.getAllByRole('checkbox')).toEqual([
      selectAll(),
      box('Biology'),
      box('Chemistry.apkg'),
    ]);
  });

  it('asks for a second deck before it lets the download start', () => {
    mockJobs = [buildJob(1, 'Biology'), buildJob(2, 'History')];
    renderPage();
    fireEvent.click(box('Biology'));
    expect(bar()).toHaveTextContent('1 deck selected');
    expect(bar()).toHaveTextContent('Select 1 more to download them together.');
    expect(
      within(bar()).getByRole('button', { name: 'Download' })
    ).toBeDisabled();

    fireEvent.click(box('History'));
    expect(bar()).toHaveTextContent('2 decks selected');
    expect(
      within(bar()).getByRole('button', { name: 'Download' })
    ).toBeEnabled();
  });

  it('downloads the selection as a .zip by default and counts it once', async () => {
    mockJobs = [buildJob(1, 'Biology'), buildJob(2, 'History')];
    selectionResponse = {
      status: 200,
      body: {
        token: 'tok-1',
        included: [
          { key: 'deck-1.apkg', name: 'Biology' },
          { key: 'deck-2.apkg', name: 'History' },
        ],
        missing: [],
      },
    };
    renderPage();
    fireEvent.click(selectAll());
    fireEvent.click(within(bar()).getByRole('button', { name: 'Download' }));

    const dialog = screen.getByRole('dialog', { name: 'Download 2 decks' });
    expect(
      within(dialog).getByRole('radio', { name: /Separate decks/ })
    ).toBeChecked();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Download' }));

    expect(
      await screen.findByText('Downloading 2 decks as one .zip.')
    ).toBeInTheDocument();
    expect(selectionRequests).toEqual([
      { keys: ['deck-1.apkg', 'deck-2.apkg'], format: 'zip' },
    ]);
    expect(anchorClicks).toEqual(['/api/download/selection/tok-1']);
    expect(
      mockTrack.mock.calls.filter(([name]) => name === 'decks_bulk_downloaded')
    ).toEqual([
      [
        'decks_bulk_downloaded',
        { format: 'zip', deck_count: 2, missing_count: 0 },
      ],
    ]);
    expect(box('Biology')).not.toBeChecked();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('names the deck it left out of a combined download', async () => {
    mockJobs = [
      buildJob(1, 'Biology'),
      buildJob(2, 'History'),
      buildJob(3, 'Art'),
    ];
    selectionResponse = {
      status: 200,
      body: {
        token: 'tok-2',
        included: [
          { key: 'deck-1.apkg', name: 'Biology' },
          { key: 'deck-2.apkg', name: 'History' },
        ],
        missing: [{ key: 'deck-3.apkg', name: 'Art', reason: 'missing' }],
      },
    };
    renderPage();
    fireEvent.click(selectAll());
    fireEvent.click(within(bar()).getByRole('button', { name: 'Download' }));
    fireEvent.click(screen.getByRole('radio', { name: /One combined deck/ }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Download',
      })
    );

    expect(
      await screen.findByText('Downloading 2 decks combined into one.')
    ).toBeInTheDocument();
    expect(bar()).toHaveTextContent('2 of 3 decks included.');
    expect(bar()).toHaveTextContent(
      'Art is no longer stored. Convert it again to download it.'
    );
    expect(selectionRequests).toEqual([
      {
        keys: ['deck-1.apkg', 'deck-2.apkg', 'deck-3.apkg'],
        format: 'merged',
      },
    ]);
  });

  it('says how large the selection is when it is over the limit', async () => {
    mockJobs = [buildJob(1, 'Biology'), buildJob(2, 'History')];
    selectionResponse = {
      status: 413,
      body: { code: 'too_large', limitBytes: 500 * MB, bytes: 620.4 * MB },
    };
    renderPage();
    fireEvent.click(selectAll());
    fireEvent.click(within(bar()).getByRole('button', { name: 'Download' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Download',
      })
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'These 2 decks are 620.4 MB together. The limit is 500 MB. Select fewer decks.'
    );
    expect(anchorClicks).toEqual([]);
    expect(
      mockTrack.mock.calls.filter(([name]) => name === 'decks_bulk_downloaded')
    ).toEqual([]);
  });

  it('keeps the selection across filters and selects only what the filter shows', () => {
    mockJobs = [
      buildJob(1, 'Biology'),
      buildJob(2, 'Broken', { status: 'failed', download_key: null }),
    ];
    mockUploads = [buildUpload(11, 'Chemistry.apkg')];
    renderPage();
    fireEvent.click(box('Biology'));
    fireEvent.click(screen.getByRole('button', { name: 'Failed' }));

    expect(selectAll()).toBeDisabled();
    expect(bar()).toHaveTextContent('1 deck selected');
  });

  it('stops at 20 decks', () => {
    mockJobs = Array.from({ length: 21 }, (_, index) =>
      buildJob(index + 1, `Deck ${index + 1}`)
    );
    renderPage();
    fireEvent.click(selectAll());

    expect(bar()).toHaveTextContent('20 decks selected');
    expect(bar()).toHaveTextContent('You can download up to 20 decks at once.');
    expect(box('Deck 21')).toBeDisabled();
    expect(box('Deck 1')).toBeEnabled();
  });

  it('counts a deck listed as both a conversion and its stored file once', () => {
    mockJobs = [
      buildJob(1, 'Biology', { download_key: 'upload-11.apkg' }),
      buildJob(2, 'History'),
    ];
    mockUploads = [buildUpload(11, 'Biology.apkg')];
    renderPage();
    fireEvent.click(box('Biology'));

    expect(box('Biology.apkg')).toBeChecked();
    expect(bar()).toHaveTextContent('1 deck selected');
  });
  const readySelection = (missingCount = 0) => ({
    status: 200,
    body: {
      token: 'tok-3',
      included: [
        { key: 'deck-1.apkg', name: 'Biology' },
        { key: 'deck-2.apkg', name: 'History' },
      ],
      missing: Array.from({ length: missingCount }, (_, index) => ({
        key: `gone-${index}.apkg`,
        name: `Gone ${index}`,
        reason: 'missing',
      })),
    },
  });

  const openDialog = () => {
    fireEvent.click(selectAll());
    fireEvent.click(within(bar()).getByRole('button', { name: 'Download' }));
    return screen.getByRole('dialog');
  };

  const actAsModalDialog = () => {
    const prototype = HTMLDialogElement.prototype as Partial<
      Pick<HTMLDialogElement, 'showModal' | 'close'>
    >;
    prototype.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    prototype.close = function (this: HTMLDialogElement) {
      if (!this.hasAttribute('open')) return;
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    };
    const focus = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
      this: HTMLElement,
      options?: FocusOptions
    ) {
      const modal = document.querySelector('dialog[open]');
      if (modal != null && !modal.contains(this)) return;
      focus.call(this, options);
    });
    return () => {
      delete prototype.showModal;
      delete prototype.close;
    };
  };

  it.each([
    [
      'Cancel',
      (dialog: HTMLElement) =>
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' })),
    ],
    [
      '×',
      (dialog: HTMLElement) =>
        fireEvent.click(within(dialog).getByRole('button', { name: 'Close' })),
    ],
    [
      'Escape',
      (dialog: HTMLElement) => act(() => (dialog as HTMLDialogElement).close()),
    ],
  ])(
    'puts focus back on the bar Download button after %s closes the modal dialog',
    (_label, close) => {
      const restoreDialog = actAsModalDialog();
      try {
        mockJobs = [buildJob(1, 'Biology'), buildJob(2, 'History')];
        renderPage();
        const dialog = openDialog();
        expect(dialog).toHaveAttribute('open');
        close(dialog);

        expect(screen.queryByRole('dialog')).toBeNull();
        expect(document.activeElement).toBe(
          within(bar()).getByRole('button', { name: 'Download' })
        );
      } finally {
        restoreDialog();
      }
    }
  );

  it('moves focus to Dismiss once the download starts, and to the deck table after it', async () => {
    mockJobs = [buildJob(1, 'Biology'), buildJob(2, 'History')];
    selectionResponse = readySelection();
    renderPage();
    fireEvent.click(
      within(openDialog()).getByRole('button', { name: 'Download' })
    );

    const dismiss = await within(bar()).findByRole('button', {
      name: 'Dismiss',
    });
    expect(document.activeElement).toBe(dismiss);
    fireEvent.click(dismiss);
    expect(document.activeElement).toBe(screen.getByRole('table'));
  });

  it('moves focus to the deck table when Clear removes the bar', () => {
    mockJobs = [buildJob(1, 'Biology'), buildJob(2, 'History')];
    renderPage();
    fireEvent.click(selectAll());
    fireEvent.click(within(bar()).getByRole('button', { name: 'Clear' }));

    expect(screen.queryByRole('region', { name: 'Selected decks' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('table'));
  });

  it('reserves room for the bar below everything else on the page', () => {
    mockJobs = [buildJob(1, 'Biology'), buildJob(2, 'History')];
    renderPage();
    fireEvent.click(box('Biology'));

    const updated = screen.getByText(/^Updated /);
    expect(
      updated.compareDocumentPosition(bar()) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('sizes the room it reserves from the height the bar actually has', () => {
    let resizeBar: (() => void) | null = null;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resizeBar = callback;
        }
        observe() {}
        unobserve() {}
        disconnect() {
          resizeBar = null;
        }
      }
    );
    let barHeight = 96;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        const height = this.getAttribute('role') === 'status' ? barHeight : 0;
        return DOMRect.fromRect({ x: 0, y: 0, width: 0, height });
      }
    );
    try {
      mockJobs = [buildJob(1, 'Biology'), buildJob(2, 'History')];
      renderPage();
      fireEvent.click(box('Biology'));

      expect(bar().style.getPropertyValue('--selection-bar-height')).toBe(
        '96px'
      );
      barHeight = 412.5;
      act(() => resizeBar?.());
      expect(bar().style.getPropertyValue('--selection-bar-height')).toBe(
        '413px'
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps a long list of decks no longer stored inside a bar that scrolls', async () => {
    mockJobs = [buildJob(1, 'Biology'), buildJob(2, 'History')];
    selectionResponse = readySelection(10);
    renderPage();
    fireEvent.click(
      within(openDialog()).getByRole('button', { name: 'Download' })
    );

    await within(bar()).findByRole('button', { name: 'Dismiss' });
    const panel = within(bar()).getByRole('status');
    expect(within(panel).getAllByRole('listitem')).toHaveLength(10);
  });
});
