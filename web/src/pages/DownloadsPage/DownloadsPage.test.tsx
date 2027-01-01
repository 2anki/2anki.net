import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { DownloadsPage, renderJobStatusCell } from './DownloadsPage';
import { forgetNoticesShownThisLoad } from '../../lib/analytics/trackNoticeOncePerLoad';
import i18n from '../../lib/i18n';
import { UserNotice } from '../../lib/errors/UserNotice';
import type JobResponse from '@server/types/JobResponse';
import type { JobsId } from '@server/data_layer/public/Jobs';
import type { ActiveShare } from '../../lib/backend/getSharedDeck';

vi.mock('./hooks/useJobs', () => ({
  default: () => ({
    jobs: mockJobs,
    deleteJob: vi.fn(),
    restartJob: vi.fn(),
    refreshJobs: mockRefreshJobs,
    lastFetchedAt: new Date('2026-05-18T12:00:00Z'),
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

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    getJobReport: mockGetJobReport,
    convert: mockConvert,
  }),
}));

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: { locals: { patreon: false, subscriber: false } },
  }),
}));

vi.mock('./hooks/useDropboxUploads', () => ({
  default: () => ({
    uploads: mockDropboxUploads,
    loading: false,
    error: false,
    deleteUpload: vi.fn(),
    loadMore: vi.fn(),
    hasMore: false,
  }),
}));

vi.mock('./hooks/useGoogleDriveUploads', () => ({
  default: () => ({
    uploads: mockGoogleDriveUploads,
    loading: false,
    error: false,
    deleteUpload: vi.fn(),
    loadMore: vi.fn(),
    hasMore: false,
  }),
}));

vi.mock('./hooks/useActiveShares', () => ({
  useActiveShares: () => mockActiveShares,
}));

type AnalyticsGlobals = {
  hj?: ReturnType<typeof vi.fn>;
  gtag?: ReturnType<typeof vi.fn>;
};

const mockGetJobReport = vi.fn().mockResolvedValue(null);
const mockConvert = vi.fn().mockResolvedValue(new Response(null));
const mockRefreshJobs = vi.fn().mockResolvedValue(undefined);

let mockActiveShares: ActiveShare[] = [];
let mockJobs: JobResponse[] = [];
let mockUploads: {
  id: string;
  size_mb: number;
  owner: number;
  key: string;
  filename: string;
  object_id: string;
  created_at: string | null;
  source?: string | null;
  dropped_image_count?: number | null;
  image_drop_reason?: string | null;
  empty_back_count?: number | null;
}[] = [];
let mockDropboxUploads: {
  id: number;
  bytes: number;
  name: string;
  created_at: string | null;
}[] = [];
let mockGoogleDriveUploads: {
  id: string;
  iconUrl: string;
  mimeType: string;
  name: string;
  sizeBytes: string | null;
  url: string;
  last_converted_at: string | null;
}[] = [];

const buildJob = (overrides: Partial<JobResponse> = {}): JobResponse => ({
  id: 1 as JobsId,
  owner: 'owner-1',
  object_id: 'page-id',
  status: 'started',
  created_at: new Date('2026-05-10T11:30:00Z'),
  last_edited_time: new Date('2026-05-10T11:30:00Z'),
  title: 'Active conversion',
  type: 'page',
  job_reason_failure: null,
  card_count: null,
  restartable: false,
  download_key: null,
  upload_id: null,
  empty_back_count: 0,
  ...overrides,
});

const renderAt = (path: string) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={[path]}>
        <DownloadsPage setError={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>
  );

describe('DownloadsPage paywall query param', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-10T12:00:00Z'));
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockJobs = [buildJob()];
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('shows no upgrade banner, even for the query the removed one listened for', () => {
    renderAt('/downloads?paywall=1');
    expect(
      screen.queryByText('One conversion at a time on the free plan')
    ).not.toBeInTheDocument();
  });
});

describe('DownloadsPage translation safety', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-10T12:00:00Z'));
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockJobs = [buildJob()];
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('opts the polling job rows out of browser translation', () => {
    const { container } = renderAt('/downloads');
    expect(container.querySelector('tbody')).toHaveAttribute('translate', 'no');
  });
});

describe('DownloadsPage removed deck-sharing survey', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-18T12:00:00Z'));
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockJobs = [
      buildJob({ status: 'done', download_key: 'deck-1.apkg', card_count: 3 }),
    ];
    mockUploads = [
      {
        id: 'u1',
        size_mb: 1,
        owner: 1,
        key: 'deck-2.apkg',
        filename: 'deck.apkg',
        object_id: 'o1',
        created_at: '2026-05-18T10:00:00Z',
      },
    ];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
    mockActiveShares = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
    mockActiveShares = [];
  });

  it('offers no share-with-your-class entry on ready job or upload rows', () => {
    const { container } = renderAt('/downloads');
    expect(screen.getAllByText('Active conversion').length).toBeGreaterThan(0);
    expect(
      container.querySelector('a[href="/api/download/u/deck-2.apkg"]')
    ).toBeInTheDocument();
    expect(
      screen.queryAllByText('Share with your class or audience')
    ).toHaveLength(0);
    expect(
      screen.queryByText('Who would you share this deck with?')
    ).not.toBeInTheDocument();
  });

  it('keeps the Shared badge on an upload row with an active share link', () => {
    mockActiveShares = [
      {
        token: 'tok-1',
        upload_key: 'deck-2.apkg',
        url: 'https://2anki.net/s/tok-1',
        created_at: '2026-05-18T10:00:00Z',
        view_count: 0,
      },
    ];
    renderAt('/downloads');
    expect(screen.getByRole('link', { name: 'Shared' })).toHaveAttribute(
      'href',
      '/preview/apkg/deck-2.apkg'
    );
  });
});

describe('DownloadsPage empty state', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-18T12:00:00Z'));
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockJobs = [];
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('shows empty state when all four sources are empty', () => {
    renderAt('/downloads');
    expect(screen.getByText('No decks yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Upload a file' })).toHaveAttribute(
      'href',
      '/upload/'
    );
  });

  it('hides empty state when doneJobs has entries', () => {
    mockJobs = [buildJob({ status: 'done' })];
    renderAt('/downloads');
    expect(screen.queryByText('No decks yet')).not.toBeInTheDocument();
  });

  it('hides empty state when uploads has entries', () => {
    mockUploads = [
      {
        id: 'u1',
        size_mb: 1,
        owner: 1,
        key: 'k1',
        filename: 'deck.apkg',
        object_id: 'o1',
        created_at: '2026-05-18T10:00:00Z',
      },
    ];
    renderAt('/downloads');
    expect(screen.queryByText('No decks yet')).not.toBeInTheDocument();
  });
});

describe('DownloadsPage chip filters', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-18T12:00:00Z'));
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockUploads = [];
    mockDropboxUploads = [
      {
        id: 10,
        bytes: 1024,
        name: 'notes.html',
        created_at: '2026-05-17T08:00:00Z',
      },
    ];
    mockGoogleDriveUploads = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('chip filter ?filter=in-progress shows only active jobs', () => {
    mockJobs = [
      buildJob({ id: 1 as JobsId, status: 'started', title: 'Active job' }),
      buildJob({ id: 2 as JobsId, status: 'done', title: 'Done job' }),
    ];
    renderAt('/downloads?filter=in-progress');
    expect(screen.getByText('Active job')).toBeInTheDocument();
    expect(screen.queryByText('Done job')).not.toBeInTheDocument();
  });

  it('only offers source filters for sources in the list', () => {
    mockJobs = [];
    renderAt('/downloads');
    expect(
      screen.getByRole('button', { name: 'From Dropbox' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'From Drive' })
    ).not.toBeInTheDocument();
  });

  it('keeps an empty source filter visible until the user switches back to All', () => {
    mockJobs = [buildJob({ status: 'done', title: 'Notion deck' })];
    renderAt('/downloads?filter=drive');
    expect(
      screen.getByRole('button', { name: 'From Drive', pressed: true })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(
      screen.queryByRole('button', { name: 'From Drive' })
    ).not.toBeInTheDocument();
    expect(screen.getByText('Notion deck')).toBeInTheDocument();
  });

  it('chip filter ?filter=dropbox shows only Dropbox rows', () => {
    mockJobs = [buildJob({ status: 'done', title: 'Notion deck' })];
    renderAt('/downloads?filter=dropbox');
    expect(screen.getByText('notes.html')).toBeInTheDocument();
    expect(screen.queryByText('Notion deck')).not.toBeInTheDocument();
  });

  it('shows "No decks match this filter." when filter has no results', () => {
    mockJobs = [];
    mockDropboxUploads = [];
    renderAt('/downloads?filter=dropbox');
    expect(screen.getByText('No decks match this filter.')).toBeInTheDocument();
  });
});

describe('DownloadsPage source labels', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-18T12:00:00Z'));
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('shows "Written with AI" label for claude jobs', () => {
    mockJobs = [
      buildJob({ type: 'claude', status: 'done', title: 'Claude deck' }),
    ];
    renderAt('/downloads');
    expect(screen.getByText('Written with AI')).toBeInTheDocument();
  });

  it('says what the page holds and what to do with a finished deck', () => {
    mockJobs = [];
    renderAt('/downloads');
    expect(
      screen.getByText(
        "Decks you've made, including ones still building. Download a finished deck and open the .apkg in Anki."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/atomic cards/i)).toBeNull();
  });

  it('shows "Notion" source label for notion jobs', () => {
    mockJobs = [
      buildJob({ type: 'page', status: 'done', title: 'Notion deck' }),
    ];
    renderAt('/downloads');
    expect(screen.getAllByText('Notion').length).toBeGreaterThan(0);
  });

  it('shows "From the app" source label for uploads saved from the app', () => {
    mockUploads = [
      {
        id: 'u-app',
        size_mb: 2,
        owner: 1,
        key: 'app-deck.apkg',
        filename: 'Pharmacology.apkg',
        object_id: '',
        created_at: '2026-05-18T10:00:00Z',
        source: 'app',
      },
    ];
    renderAt('/downloads');
    expect(screen.getByText('From the app')).toBeInTheDocument();
  });

  it('shows a done MCP deck once, labeled "Made with Claude"', () => {
    mockJobs = [
      buildJob({
        type: 'mcp',
        status: 'done',
        object_id: 'mcp-deck-uuid',
        title: 'Claude connector deck',
        download_key: 'mcp-deck.apkg',
        upload_id: 55,
      }),
    ];
    mockUploads = [
      {
        id: 'u-mcp',
        size_mb: 2,
        owner: 1,
        key: 'mcp-deck.apkg',
        filename: 'Claude connector deck',
        object_id: 'mcp-deck-uuid',
        created_at: '2026-05-18T10:00:00Z',
        source: null,
      },
    ];
    renderAt('/downloads');
    expect(screen.getByText('Made with Claude')).toBeInTheDocument();
    expect(screen.getAllByText('Claude connector deck')).toHaveLength(1);
  });
});

describe('DownloadsPage preview button on done job rows', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-18T12:00:00Z'));
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('renders the preview link when a done job has a .apkg download_key', () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        title: 'Pharmacology Ch. 4',
        download_key: 'deck-abc123.apkg',
      }),
    ];
    renderAt('/downloads');
    const previewLink = screen.getByRole('link', {
      name: 'Preview',
      description: 'Pharmacology Ch. 4',
    });
    expect(previewLink).toBeInTheDocument();
    expect(previewLink.getAttribute('href')).toBe(
      '/preview/apkg/deck-abc123.apkg'
    );
  });

  it('does not render the preview link when download_key does not end with .apkg', () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        title: 'Some deck',
        download_key: 'deck-abc123.zip',
      }),
    ];
    renderAt('/downloads');
    expect(
      screen.queryByRole('link', { name: 'Preview', description: 'Some deck' })
    ).not.toBeInTheDocument();
  });
});

describe('renderJobStatusCell — URL construction', () => {
  it('uses /api/download/u/<download_key> when download_key is present', () => {
    const job = buildJob({
      status: 'done',
      type: 'page',
      download_key: 'abc123.apkg',
      upload_id: 5,
    });
    const result = renderJobStatusCell(job, i18n.t);
    const { container } = render(<>{result}</>);
    const link = container.querySelector('a');
    expect(link?.getAttribute('href')).toBe('/api/download/u/abc123.apkg');
  });

  it('renders no Download action when download_key is null on a done job', () => {
    const job = buildJob({
      status: 'done',
      type: 'page',
      download_key: null,
      upload_id: null,
    });
    const result = renderJobStatusCell(job, i18n.t);
    expect(result).toBeNull();
  });

  it('links a finished Anki import to its Notion page without the title slug', () => {
    const job = buildJob({
      status: 'done',
      type: 'apkg_import',
      download_key: null,
      upload_id: null,
      job_reason_failure: JSON.stringify({
        notion_page_url: `https://www.notion.so/Qzx-synthetic-import-${'a'.repeat(32)}`,
      }),
    });
    const { container } = render(<>{renderJobStatusCell(job, i18n.t)}</>);
    expect(container.querySelector('a')?.getAttribute('href')).toBe(
      `https://www.notion.so/${'a'.repeat(32)}`
    );
  });

  it('masks a finished Anki import link whose URL carries no page id', () => {
    const job = buildJob({
      status: 'done',
      type: 'apkg_import',
      download_key: null,
      upload_id: null,
      job_reason_failure: JSON.stringify({
        notion_page_url: 'https://www.notion.com/Qzx-synthetic-import',
      }),
    });
    const { container } = render(<>{renderJobStatusCell(job, i18n.t)}</>);
    const link = container.querySelector('a');
    expect(link?.getAttribute('href')).toBe(
      'https://www.notion.com/Qzx-synthetic-import'
    );
    expect(link?.closest('[data-hj-suppress]')).not.toBeNull();
  });

  it('renders in-progress indicator for non-terminal status', () => {
    const job = buildJob({
      status: 'started',
      download_key: null,
      upload_id: null,
    });
    const result = renderJobStatusCell(job, i18n.t);
    expect(result).not.toBeNull();
  });
});

describe('DownloadsPage deck feedback prompt', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-18T12:00:00Z'));
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    localStorage.clear();
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        title: 'Pharmacology Ch. 4',
        download_key: 'deck-abc123.apkg',
      }),
    ];
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('hides the feedback prompt until a deck is downloaded', () => {
    renderAt('/downloads');
    expect(
      screen.queryByText('Did this deck come out right?')
    ).not.toBeInTheDocument();
  });

  it('shows the feedback prompt after clicking a download link', () => {
    renderAt('/downloads');
    fireEvent.click(
      screen.getByRole('link', {
        name: 'Download',
        description: 'Pharmacology Ch. 4',
      })
    );
    expect(
      screen.getByText('Did this deck come out right?')
    ).toBeInTheDocument();
  });

  it('does not ask about a deck that was cut at the card limit', () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        title: 'Pharmacology Ch. 4',
        download_key: 'deck-abc123.apkg',
        job_reason_failure: JSON.stringify({
          code: 'monthly_limit_partial',
          cards_delivered: 100,
          cards_held_back: 40,
          limit: 100,
        }),
      }),
    ];
    renderAt('/downloads');
    fireEvent.click(
      screen.getByRole('link', {
        name: 'Download',
        description: 'Pharmacology Ch. 4',
      })
    );
    expect(
      screen.queryByText('Did this deck come out right?')
    ).not.toBeInTheDocument();
  });

  it('keeps the feedback prompt hidden after download when suppressed', () => {
    localStorage.setItem(
      '2anki_deck_feedback_suppressed_until',
      String(Date.now() + 60_000)
    );
    renderAt('/downloads');
    fireEvent.click(
      screen.getByRole('link', {
        name: 'Download',
        description: 'Pharmacology Ch. 4',
      })
    );
    expect(
      screen.queryByText('Did this deck come out right?')
    ).not.toBeInTheDocument();
  });
});

const panelWrapperAround = (content: HTMLElement): HTMLElement => {
  const wrapper = content.closest('td')?.firstElementChild;
  expect(wrapper).toBeInstanceOf(HTMLElement);
  return wrapper as HTMLElement;
};

const declaredRule = (element: HTMLElement, mediaText: string) => {
  const style = Array.from(document.styleSheets)
    .flatMap((sheet) => Array.from(sheet.cssRules))
    .filter(
      (rule): rule is CSSMediaRule =>
        rule instanceof CSSMediaRule && rule.media.mediaText === mediaText
    )
    .flatMap((rule) => Array.from(rule.cssRules))
    .find(
      (rule): rule is CSSStyleRule =>
        rule instanceof CSSStyleRule && element.matches(rule.selectorText)
    )?.style;
  return {
    position: style?.position,
    insetInlineStart: style?.getPropertyValue('inset-inline-start'),
    maxWidth: style?.maxWidth,
  };
};

const narrowScreenRulesFor = (element: HTMLElement) => ({
  below1024: declaredRule(element, '(max-width: 1023px)'),
  upTo768: declaredRule(element, '(max-width: 768px)'),
});

const STICKY_PANEL_RULES = {
  below1024: {
    position: 'sticky',
    insetInlineStart: '1rem',
    maxWidth: 'calc(-5rem + 100vw)',
  },
  upTo768: {
    position: '',
    insetInlineStart: '',
    maxWidth: 'calc(-4rem + 100vw)',
  },
};

describe('DownloadsPage failure reason panel', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-19T12:00:00Z'));
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('expands failure reason panel when clicking failed status tag', () => {
    mockJobs = [
      buildJob({
        status: 'failed',
        title: 'Failed deck',
        job_reason_failure:
          'Your page title has a "/" in it, which we can\'t save as a filename. Rename the page in Notion (try a dash or "and") and convert again.',
      }),
    ];
    renderAt('/downloads');

    const statusButton = screen.getByRole('button', {
      name: /Show failure reason/i,
    });
    fireEvent.click(statusButton);

    expect(
      screen.getByText(/Your page title has a "\/" in it/)
    ).toBeInTheDocument();
  });

  it('gives a job that unpacked past the limit the next step, not the server sentence', () => {
    mockJobs = [
      buildJob({
        status: 'failed',
        title: 'Export-1234.zip',
        job_reason_failure:
          'This upload is too large to process — it decompresses to over 4.0 GB. Split it into smaller uploads and try again.',
      }),
    ];
    renderAt('/downloads');
    fireEvent.click(
      screen.getByRole('button', { name: /Show failure reason/i })
    );

    expect(
      screen.getByText(
        'This upload is too large to process. Split it into smaller uploads and try again.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/decompresses to over/)).toBeNull();
  });

  it('wraps the failure reason in the element the narrow-screen sticky rules select', () => {
    mockJobs = [
      buildJob({
        status: 'failed',
        job_reason_failure:
          'Your page title has a "/" in it, which we can\'t save as a filename. Rename the page in Notion (try a dash or "and") and convert again.',
      }),
    ];
    renderAt('/downloads');
    fireEvent.click(
      screen.getByRole('button', { name: /Show failure reason/i })
    );

    const wrapper = panelWrapperAround(
      screen.getByText(/Your page title has a "\/" in it/)
    );
    expect(narrowScreenRulesFor(wrapper)).toEqual(STICKY_PANEL_RULES);
  });

  it('opens the column mapping dialog from Map columns inside the failure panel wrapper', () => {
    mockJobs = [
      buildJob({
        status: 'failed',
        type: 'database',
        job_reason_failure:
          'COLUMNS_AMBIGUOUS:{"columns":["Term","Definition","Notes"]}',
      }),
    ];
    renderAt('/downloads');
    fireEvent.click(
      screen.getByRole('button', { name: /Show failure reason/i })
    );

    const mapColumns = screen.getByRole('button', { name: 'Map columns' });
    expect(narrowScreenRulesFor(panelWrapperAround(mapColumns))).toEqual(
      STICKY_PANEL_RULES
    );
    expect(screen.queryByText('Map your columns')).not.toBeInTheDocument();

    fireEvent.click(mapColumns);

    expect(screen.getByText('Map your columns')).toBeInTheDocument();
  });

  it('collapses panel when clicking chevron again', () => {
    mockJobs = [
      buildJob({
        status: 'failed',
        job_reason_failure:
          'Your page title has a "/" in it, which we can\'t save as a filename. Rename the page in Notion (try a dash or "and") and convert again.',
      }),
    ];
    renderAt('/downloads');

    const statusButton = screen.getByRole('button', {
      name: /Show failure reason/i,
    });
    fireEvent.click(statusButton);
    expect(
      screen.getByText(/Your page title has a "\/" in it/)
    ).toBeInTheDocument();

    const collapseButton = screen.getByRole('button', {
      name: /Collapse failure reason/i,
    });
    fireEvent.click(collapseButton);
    expect(
      screen.queryByText(/Your page title has a "\/" in it/)
    ).not.toBeInTheDocument();
  });

  it('auto-expands most recent failed job if last_edited_time is within 10 minutes', () => {
    mockJobs = [
      buildJob({
        id: 1 as JobsId,
        status: 'failed',
        last_edited_time: new Date('2026-05-19T11:55:00Z'),
        job_reason_failure:
          'Your page title has a "/" in it, which we can\'t save as a filename. Rename the page in Notion (try a dash or "and") and convert again.',
      }),
    ];
    renderAt('/downloads');

    expect(
      screen.getByText(/Your page title has a "\/" in it/)
    ).toBeInTheDocument();
  });

  it('does not auto-expand if last_edited_time is older than 10 minutes', () => {
    mockJobs = [
      buildJob({
        status: 'failed',
        last_edited_time: new Date('2026-05-19T11:45:00Z'),
        job_reason_failure:
          'Your page title has a "/" in it, which we can\'t save as a filename. Rename the page in Notion (try a dash or "and") and convert again.',
      }),
    ];
    renderAt('/downloads');

    expect(
      screen.queryByText(/Your page title has a "\/" in it/)
    ).not.toBeInTheDocument();
  });

  it('shows the toggle teaching copy and docs CTA for empty deck errors without a click', () => {
    mockJobs = [
      buildJob({
        status: 'failed',
        job_reason_failure:
          "No cards in this deck yet. 2anki makes a card from every Notion toggle — the toggle title becomes the question, what's inside becomes the answer. Wrap your key terms in toggles, then convert again.",
      }),
    ];
    renderAt('/downloads');

    expect(
      screen.getByText(/makes a card from every Notion toggle/i)
    ).toBeInTheDocument();
    const cta = screen.getByRole('link', {
      name: 'See how toggles become cards',
    });
    expect(cta).toHaveAttribute('href', '/documentation/cards/notion-blocks/');
  });

  it('builds the paragraphs deck a failed Notion page offers when the person picks it', async () => {
    mockConvert.mockClear();
    mockJobs = [
      buildJob({
        status: 'failed',
        object_id: 'notion-page-id',
        title: 'Cell biology',
        job_reason_failure:
          "No cards in this deck yet. 2anki makes a card from every Notion toggle — the toggle title becomes the question, what's inside becomes the answer. Wrap your key terms in toggles, then convert again.",
        rescue_candidates: [
          {
            rule: 'paragraphs',
            cards: 5,
            sample: [{ front: 'Osmosis', back: 'Osmosis moves water.' }],
          },
        ],
      }),
    ];
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 200 }));
    onTestFinished(() => fetchSpy.mockRestore());
    renderAt('/downloads');

    expect(screen.getByText('Osmosis moves water.')).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Make 5 cards from the paragraphs' })
    );

    expect(mockConvert).toHaveBeenCalledWith(
      'notion-page-id',
      'page',
      'Cell biology',
      undefined,
      'paragraphs'
    );
    const trackedEvents = fetchSpy.mock.calls
      .filter(([url]) => url === '/api/events/track')
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(trackedEvents).toContainEqual({
      name: 'notion_rescue_chosen',
      props: { rule: 'paragraphs', cards: 5 },
    });
  });

  it('tells a free user over the limit why the picked deck did not start', async () => {
    mockConvert.mockClear();
    mockConvert.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          reason: 'monthly_limit',
          cards_used: 100,
          limit: 100,
        }),
        { status: 402 }
      )
    );
    mockJobs = [
      buildJob({
        status: 'failed',
        job_reason_failure:
          "No cards in this deck yet. 2anki makes a card from every Notion toggle — the toggle title becomes the question, what's inside becomes the answer. Wrap your key terms in toggles, then convert again.",
        rescue_candidates: [{ rule: 'paragraphs', cards: 5 }],
      }),
    ];
    renderAt('/downloads');
    vi.useRealTimers();

    fireEvent.click(
      screen.getByRole('button', { name: 'Make 5 cards from the paragraphs' })
    );

    expect(
      await screen.findByText(/You've reached your 100 free cards this month/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Upgrade to Pro' })
    ).toHaveAttribute('href', '/pricing/?source=downloads-limit');
  });

  it('asks to try again when the picked deck could not be reached', async () => {
    mockConvert.mockClear();
    mockConvert.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    mockJobs = [
      buildJob({
        status: 'failed',
        job_reason_failure:
          "No cards in this deck yet. 2anki makes a card from every Notion toggle — the toggle title becomes the question, what's inside becomes the answer. Wrap your key terms in toggles, then convert again.",
        rescue_candidates: [{ rule: 'paragraphs', cards: 5 }],
      }),
    ];
    renderAt('/downloads');
    vi.useRealTimers();

    fireEvent.click(
      screen.getByRole('button', { name: 'Make 5 cards from the paragraphs' })
    );

    expect(
      await screen.findByText("Couldn't start this deck. Try again.")
    ).toBeInTheDocument();
  });

  it('does not render a show/collapse toggle for empty deck errors', () => {
    mockJobs = [
      buildJob({
        status: 'failed',
        job_reason_failure:
          "No cards in this deck yet. 2anki makes a card from every Notion toggle — the toggle title becomes the question, what's inside becomes the answer. Wrap your key terms in toggles, then convert again.",
      }),
    ];
    renderAt('/downloads');

    expect(
      screen.queryByRole('button', { name: /Show failure reason/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Collapse failure reason/i })
    ).not.toBeInTheDocument();
  });

  it('does not show the toggles docs CTA for non-empty-deck errors', () => {
    mockJobs = [
      buildJob({
        status: 'failed',
        job_reason_failure:
          'Your page title has a "/" in it, which we can\'t save as a filename. Rename the page in Notion (try a dash or "and") and convert again.',
      }),
    ];
    renderAt('/downloads');

    const statusButton = screen.getByRole('button', {
      name: /Show failure reason/i,
    });
    fireEvent.click(statusButton);

    expect(
      screen.queryByRole('link', { name: 'See how toggles become cards' })
    ).not.toBeInTheDocument();
  });
});

describe('DownloadsPage monthly limit panel', () => {
  const monthlyLimitReason = JSON.stringify({
    code: 'monthly_limit',
    cards_used: 56,
    limit: 100,
    reset_on: '2026-07-01T00:00:00.000Z',
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-19T12:00:00Z'));
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
    mockJobs = [
      buildJob({
        status: 'failed',
        title: 'Big deck',
        last_edited_time: new Date('2026-06-10T11:30:00Z'),
        created_at: new Date('2026-06-10T11:30:00Z'),
        job_reason_failure: monthlyLimitReason,
      }),
    ];
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('auto-expands the paywall panel inline on load without any click', () => {
    renderAt('/downloads');
    expect(
      screen.getByText("You've used 56 of your 100 free cards this month")
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Your free cards refresh on 1 July 2026/)
    ).toBeInTheDocument();
  });

  it('labels the collapsed chip neutrally instead of the red failed tag', () => {
    renderAt('/downloads');
    expect(screen.getByText('Monthly limit reached')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /monthly limit details/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Show failure reason/i })
    ).not.toBeInTheDocument();
  });

  it('leads the panel with the Day Pass primary CTA', () => {
    renderAt('/downloads');
    expect(
      screen.getByRole('button', { name: 'Get Day Pass · $6' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Get Week Pass · $12' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Upgrade to Pro' })
    ).toBeInTheDocument();
  });

  describe('paywall wrapper inside the scrolling table', () => {
    const renderPaywallWrapper = (): HTMLElement => {
      renderAt('/downloads');
      return panelWrapperAround(
        screen.getByRole('button', { name: 'Get Day Pass · $6' })
      );
    };

    const refusalWith = (payload: Record<string, unknown>) => {
      mockJobs = [
        buildJob({
          status: 'failed',
          title: 'Big deck',
          last_edited_time: new Date('2026-06-10T11:30:00Z'),
          created_at: new Date('2026-06-10T11:30:00Z'),
          job_reason_failure: JSON.stringify({
            code: 'monthly_limit',
            reset_on: '2026-07-01T00:00:00.000Z',
            ...payload,
          }),
        }),
      ];
    };

    it.each([
      ['refused with cards left', { cards_used: 56, limit: 100 }],
      ['refused with no cards left', { cards_used: 100, limit: 100 }],
      [
        'refused at the throwaway-address deck cap',
        { cards_used: 0, limit: 100, deck_cap: 21 },
      ],
    ])(
      'wraps the paywall in the element the narrow-screen sticky rules select when %s',
      (_, payload) => {
        refusalWith(payload);
        expect(narrowScreenRulesFor(renderPaywallWrapper())).toEqual(
          STICKY_PANEL_RULES
        );
      }
    );

    it("leaves the paywall wrapper static at jsdom's 1024px window", () => {
      const style = getComputedStyle(renderPaywallWrapper());
      expect({
        position: style.position,
        left: style.left,
        maxWidth: style.maxWidth,
      }).toEqual({
        position: 'static',
        left: 'auto',
        maxWidth: 'none',
      });
    });
  });

  it('stays collapsed after the user closes the panel', () => {
    renderAt('/downloads');
    fireEvent.click(
      screen.getByRole('button', { name: /Collapse monthly limit details/i })
    );
    expect(
      screen.queryByText("You've used 56 of your 100 free cards this month")
    ).not.toBeInTheDocument();
  });
});

describe('DownloadsPage notion_token_expired failure panel', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-25T12:00:00Z'));
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('shows reconnect CTA for a Notion job with notion_token_expired reason', () => {
    mockJobs = [
      buildJob({
        status: 'failed',
        type: 'page',
        last_edited_time: new Date('2026-05-25T11:55:00Z'),
        job_reason_failure: 'notion_token_expired',
      }),
    ];
    renderAt('/downloads');

    expect(
      screen.getByText(
        'Notion connection expired. Reconnect to keep converting pages.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Reconnect Notion' })
    ).toHaveAttribute('href', '/notion');
  });

  it('does not show a restart button for notion_token_expired failure', () => {
    mockJobs = [
      buildJob({
        status: 'failed',
        type: 'page',
        restartable: true,
        last_edited_time: new Date('2026-05-25T11:55:00Z'),
        job_reason_failure: 'notion_token_expired',
      }),
    ];
    renderAt('/downloads');

    expect(
      screen.queryByRole('button', { name: /Restart job/i })
    ).not.toBeInTheDocument();
  });

  it('does not show reconnect CTA for a file-upload job with notion_token_expired reason', () => {
    mockJobs = [
      buildJob({
        status: 'failed',
        type: 'claude',
        last_edited_time: new Date('2026-05-25T11:55:00Z'),
        job_reason_failure: 'notion_token_expired',
      }),
    ];
    renderAt('/downloads');

    expect(
      screen.queryByRole('link', { name: 'Reconnect Notion' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        'Notion connection expired. Reconnect to keep converting pages.'
      )
    ).not.toBeInTheDocument();
  });

  it('does not show reconnect CTA for a Notion job with a generic failure reason', () => {
    mockJobs = [
      buildJob({
        status: 'failed',
        type: 'page',
        last_edited_time: new Date('2026-05-25T11:45:00Z'),
        job_reason_failure: 'Something went wrong on our end.',
      }),
    ];
    renderAt('/downloads');

    const statusButton = screen.getByRole('button', {
      name: /Show failure reason/i,
    });
    fireEvent.click(statusButton);

    expect(
      screen.queryByRole('link', { name: 'Reconnect Notion' })
    ).not.toBeInTheDocument();
  });
});

describe('DownloadsPage cancel_during_generating telemetry', () => {
  let fetchCalls: { url: string; body: Record<string, unknown> }[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-25T10:00:00Z'));
    fetchCalls = [];
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    globalThis.fetch = vi
      .fn()
      .mockImplementation((url: string, init?: RequestInit) => {
        if (typeof url === 'string') {
          try {
            fetchCalls.push({
              url,
              body: JSON.parse((init?.body as string) ?? '{}'),
            });
          } catch {
            /* ignore */
          }
        }
        return Promise.resolve(new Response(null, { status: 200 }));
      });
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('offers no cancel on a job the server will not stop and says why', () => {
    mockJobs = [
      buildJob({
        id: 44 as JobsId,
        status: 'step2_creating_flashcards',
        title: 'PDF notes',
      }),
    ];
    renderAt('/downloads');

    expect(
      screen.queryByRole('button', {
        name: 'Cancel',
        description: /PDF notes/i,
      })
    ).toBeNull();
    expect(screen.getByText(/Can't be stopped once started/i)).toBeDefined();
  });

  it('fires cancel_during_generating when cancel is clicked on a claude chunk job', () => {
    mockJobs = [
      buildJob({
        id: 42 as JobsId,
        status: 'claude:chunk:1:3',
        title: 'PDF notes',
      }),
    ];
    renderAt('/downloads');

    const cancelButton = screen.getByRole('button', {
      name: 'Cancel',
      description: /PDF notes/i,
    });
    fireEvent.click(cancelButton);

    const analyticsCall = fetchCalls.find(
      (c) =>
        c.url === '/api/events/track' &&
        c.body?.name === 'cancel_during_generating'
    );
    expect(analyticsCall).toBeDefined();
  });

  it('does not fire cancel_during_generating when cancel is clicked on a done job', () => {
    mockJobs = [
      buildJob({
        id: 43 as JobsId,
        status: 'done',
        title: 'Done deck',
        download_key: 'deck.apkg',
      }),
    ];
    renderAt('/downloads');

    const deleteButton = screen.getByRole('button', {
      name: 'Delete',
      description: /Done deck/i,
    });
    fireEvent.click(deleteButton);

    const analyticsCall = fetchCalls.find(
      (c) =>
        c.url === '/api/events/track' &&
        c.body?.name === 'cancel_during_generating'
    );
    expect(analyticsCall).toBeUndefined();
  });
});

describe('DownloadsPage background conversion banner', () => {
  beforeEach(() => {
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
  });

  it('tells a person who just started a background conversion that they can leave', () => {
    mockJobs = [
      buildJob({
        status: 'started',
        type: 'upload',
        title: 'Lecture slides',
      }),
    ];
    renderAt('/downloads?started=1');
    expect(
      screen.getByText(
        'Building your deck. You can leave this page, it will be in My decks when it is done.'
      )
    ).toBeInTheDocument();
  });

  it('shows no banner when the page was opened normally', () => {
    mockJobs = [
      buildJob({ status: 'started', type: 'upload', title: 'Lecture slides' }),
    ];
    renderAt('/downloads');
    expect(screen.queryByText(/Building your deck/)).toBeNull();
  });

  it('drops the banner once nothing is running', () => {
    mockJobs = [];
    renderAt('/downloads?started=1');
    expect(screen.queryByText(/Building your deck/)).toBeNull();
  });
});

describe('DownloadsPage make another deck CTA', () => {
  let fetchCalls: { url: string; body: Record<string, unknown> }[] = [];

  function LocationDisplay() {
    const location = useLocation();
    return <div data-testid="location-display">{location.pathname}</div>;
  }

  const renderWithLocation = () =>
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MemoryRouter initialEntries={['/downloads']}>
          <Routes>
            <Route
              path="/downloads"
              element={<DownloadsPage setError={vi.fn()} />}
            />
            <Route path="/upload" element={<LocationDisplay />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-03T12:00:00Z'));
    fetchCalls = [];
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    globalThis.fetch = vi
      .fn()
      .mockImplementation((url: string, init?: RequestInit) => {
        if (typeof url === 'string') {
          try {
            fetchCalls.push({
              url,
              body: JSON.parse((init?.body as string) ?? '{}'),
            });
          } catch {
            /* ignore */
          }
        }
        return Promise.resolve(new Response(null, { status: 200 }));
      });
    localStorage.clear();
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        title: 'Pharmacology Ch. 4',
        download_key: 'deck-abc123.apkg',
      }),
    ];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('hides the CTA until a deck is downloaded', () => {
    renderWithLocation();
    expect(
      screen.queryByRole('button', { name: 'Make another deck' })
    ).not.toBeInTheDocument();
  });

  it('shows the CTA after a deck download fires', () => {
    renderWithLocation();
    fireEvent.click(
      screen.getByRole('link', {
        name: 'Download',
        description: 'Pharmacology Ch. 4',
      })
    );
    expect(
      screen.getByRole('button', { name: 'Make another deck' })
    ).toBeInTheDocument();
  });

  it('fires make_another_deck_clicked and navigates to /upload on click', () => {
    const gtag = (globalThis as AnalyticsGlobals).gtag!;
    renderWithLocation();
    fireEvent.click(
      screen.getByRole('link', {
        name: 'Download',
        description: 'Pharmacology Ch. 4',
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Make another deck' }));

    expect(gtag).toHaveBeenCalledWith('event', 'make_another_deck_clicked');
    const trackCall = fetchCalls.find(
      (c) =>
        c.url === '/api/events/track' &&
        c.body?.name === 'make_another_deck_clicked'
    );
    expect(trackCall).toBeDefined();
    expect(screen.getByTestId('location-display').textContent).toBe('/upload/');
  });
});

describe('DownloadsPage view telemetry', () => {
  let fetchCalls: { url: string; body: Record<string, unknown> }[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-11T12:00:00Z'));
    fetchCalls = [];
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    globalThis.fetch = vi
      .fn()
      .mockImplementation((url: string, init?: RequestInit) => {
        if (typeof url === 'string') {
          try {
            fetchCalls.push({
              url,
              body: JSON.parse((init?.body as string) ?? '{}'),
            });
          } catch {
            /* ignore */
          }
        }
        return Promise.resolve(new Response(null, { status: 200 }));
      });
    mockJobs = [buildJob({ status: 'done', download_key: 'deck.apkg' })];
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  const downloadsPageViewedCalls = () =>
    fetchCalls.filter(
      (c) =>
        c.url === '/api/events/track' &&
        c.body?.name === 'downloads_page_viewed'
    );

  it('fires downloads_page_viewed once on mount', () => {
    renderAt('/downloads');
    expect(downloadsPageViewedCalls()).toHaveLength(1);
  });

  it('fires downloads_page_viewed only once across a re-render', () => {
    const { rerender } = render(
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
    rerender(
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
    expect(downloadsPageViewedCalls()).toHaveLength(1);
  });
});

describe('DownloadsPage truncation notice', () => {
  const truncatedJob = (subDeckRulesSkipped: boolean) =>
    buildJob({
      status: 'done',
      type: 'page',
      title: 'Long Notion Page',
      download_key: 'deck-long.apkg',
      job_reason_failure: JSON.stringify({
        code: 'notion_truncated',
        blocks_converted: 100,
        sub_deck_rules_skipped: subDeckRulesSkipped,
      }),
    });

  beforeEach(() => {
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockJobs = [truncatedJob(false)];
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
  });

  afterEach(() => {
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('keeps the truncation note out of the row until the report opens', () => {
    renderAt('/downloads');
    expect(
      screen.getByRole('button', { name: 'Conversion report' })
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Converted the first 100 blocks/)
    ).not.toBeInTheDocument();
  });

  it('shows the truncation note with the upgrade link inside the report', async () => {
    renderAt('/downloads');
    fireEvent.click(screen.getByRole('button', { name: 'Conversion report' }));
    expect(
      await screen.findByText(
        /Converted the first 100 blocks\. The free plan stops there/
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'upgrade to convert the whole page' })
    ).toHaveAttribute('href', '/pricing/?source=truncated-conversion');
    expect(
      screen.queryByText(/Sub-deck rules from toggles/)
    ).not.toBeInTheDocument();
  });

  it('adds the sub-deck rules line when they were skipped', async () => {
    mockJobs = [truncatedJob(true)];
    renderAt('/downloads');
    fireEvent.click(screen.getByRole('button', { name: 'Conversion report' }));
    expect(
      await screen.findByText(
        /Sub-deck rules from toggles, headings, and databases apply on paid plans/
      )
    ).toBeInTheDocument();
  });

  it('reports a clean conversion on a done Notion row without signals', async () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        title: 'Short Page',
        download_key: 'deck-short.apkg',
      }),
    ];
    renderAt('/downloads');
    fireEvent.click(screen.getByRole('button', { name: 'Conversion report' }));
    expect(
      await screen.findByText('Nothing was skipped: the whole page converted.')
    ).toBeInTheDocument();
  });

  it('says why the deck is thin when the empty toggles outnumber the cards', () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        title: 'Thin Page',
        download_key: 'deck-thin.apkg',
        card_count: 9,
        empty_back_count: 14,
      }),
    ];
    renderAt('/downloads');
    expect(
      screen.getByText(
        'Only 9 cards came from this page. 14 toggles had no answer inside and were skipped. Add an answer inside each, then convert again.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'See full report' })
    ).toBeInTheDocument();
  });

  it('opens the existing report modal from the thin-deck notice', async () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        title: 'Thin Page',
        download_key: 'deck-thin.apkg',
        card_count: 9,
        empty_back_count: 14,
      }),
    ];
    renderAt('/downloads');
    fireEvent.click(screen.getByRole('button', { name: 'See full report' }));
    expect(
      await screen.findByRole('dialog', { name: 'Conversion report' })
    ).toBeInTheDocument();
  });

  it('tells the person about a few empty toggles on a healthy deck without the thin-deck banner', () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        title: 'Healthy Page',
        download_key: 'deck-ok.apkg',
        card_count: 34,
        empty_back_count: 2,
      }),
    ];
    renderAt('/downloads');
    expect(
      screen.getByText(
        "2 toggles had no answer inside and were skipped, so they aren't in this deck. Add an answer to each in Notion, then convert again."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/Only 34 cards came from this page/)).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'See full report' })
    ).toBeNull();
  });

  it('says nothing about empty toggles when none were skipped', () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        title: 'Clean Page',
        download_key: 'deck-clean.apkg',
        card_count: 12,
        empty_back_count: 0,
      }),
    ];
    renderAt('/downloads');
    expect(screen.queryByText(/had no answer inside/)).toBeNull();
  });

  it('says answers that did not load from Notion apart from empty toggles', () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        title: 'Timed Out Page',
        download_key: 'deck-timeout.apkg',
        card_count: 20,
        empty_back_count: 0,
        back_fetch_failed_count: 2,
      }),
    ];
    renderAt('/downloads');
    expect(
      screen.getByText(
        "2 answers couldn't be loaded from Notion. Convert again to pick them up."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/had no answer inside/)).toBeNull();
  });

  it('says nothing about answers that did not load when all loaded', () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        title: 'Loaded Page',
        download_key: 'deck-loaded.apkg',
        card_count: 20,
        back_fetch_failed_count: 0,
      }),
    ];
    renderAt('/downloads');
    expect(screen.queryByText(/couldn't be loaded from Notion/)).toBeNull();
  });

  it('shows one empty-toggle message, not two, when the thin-deck banner is up', () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        title: 'Thin Page',
        download_key: 'deck-thin2.apkg',
        card_count: 3,
        empty_back_count: 5,
      }),
    ];
    renderAt('/downloads');
    expect(screen.getAllByText(/had no answer inside/)).toHaveLength(1);
  });

  it('says Cherry-pick left toggles out of a Notion deck and links to the card options', () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        title: 'Cherry Page',
        download_key: 'deck-cherry.apkg',
        card_count: 3,
        cherry_skipped_count: 12,
      }),
    ];
    renderAt('/downloads');
    expect(
      screen.getByText(
        'Cherry-pick is on, so 12 toggles without a 🍒 were left out of this deck.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Change Cherry-pick in card options' })
    ).toHaveAttribute('href', '/card-options?returnTo=/downloads');
  });

  it('says nothing about Cherry-pick when it left nothing out', () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        title: 'Plain Page',
        download_key: 'deck-plain.apkg',
        card_count: 8,
        cherry_skipped_count: 0,
      }),
    ];
    renderAt('/downloads');
    expect(screen.queryByText(/Cherry-pick is on/)).toBeNull();
  });

  it('shows the same candidate-skip count on the pill and the thin-deck notice', () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        title: 'Not Connected Page',
        download_key: 'deck-nc.apkg',
        card_count: 2,
        empty_back_count: 0,
        job_reason_failure: JSON.stringify({
          code: 'notion_blocks_forbidden',
          forbidden_blocks: 3,
        }),
      }),
    ];
    renderAt('/downloads');
    expect(screen.getByText('3 skipped')).toBeInTheDocument();
    expect(
      screen.getByText(
        "Only 2 cards came from this page. 3 parts aren't connected to 2anki and were skipped. In Notion, add 2anki to this page and its sub-pages under Connections, then convert again."
      )
    ).toBeInTheDocument();
  });
});

describe('DownloadsPage conversion note toggles', () => {
  beforeEach(() => {
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
  });

  afterEach(() => {
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  const doneNotionJob = (
    payload: unknown,
    overrides: Partial<JobResponse> = {}
  ) =>
    buildJob({
      status: 'done',
      type: 'page',
      title: 'Notion deck',
      download_key: 'deck.apkg',
      job_reason_failure: JSON.stringify(payload),
      ...overrides,
    });

  it('shows the skipped-count pill and reveals the notice in the report', async () => {
    mockJobs = [
      doneNotionJob({ code: 'notion_blocks_forbidden', forbidden_blocks: 3 }),
    ];
    renderAt('/downloads');

    expect(
      screen.queryByText(/isn't connected to 2anki/)
    ).not.toBeInTheDocument();
    expect(screen.getByText('3 skipped')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Conversion report/ }));
    expect(await screen.findByText(/3 parts of this page/)).toBeInTheDocument();
  });

  it('reveals the structure-rescued notice in the report', async () => {
    mockJobs = [
      doneNotionJob({ code: 'notion_structure_rescued', rule: 'heading' }),
    ];
    renderAt('/downloads');

    fireEvent.click(screen.getByRole('button', { name: 'Conversion report' }));
    expect(await screen.findByText(/Cards built from the/)).toBeInTheDocument();
  });

  it('reveals the columns-guessed notice in the report', async () => {
    mockJobs = [
      doneNotionJob(
        {
          code: 'notion_columns_guessed',
          front_field: 'Term',
          back_field: 'Definition',
        },
        { type: 'database' }
      ),
    ];
    renderAt('/downloads');

    fireEvent.click(screen.getByRole('button', { name: 'Conversion report' }));
    expect(
      await screen.findByText(/couldn't tell which columns/)
    ).toBeInTheDocument();
  });

  it('reveals the unsupported-blocks notice in the report', async () => {
    mockJobs = [
      doneNotionJob({
        code: 'notion_unsupported_blocks',
        unsupported_blocks: { pdf: 2 },
      }),
    ];
    renderAt('/downloads');

    expect(screen.getByText('2 skipped')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Conversion report/ }));
    expect(
      await screen.findByText(/couldn't be converted/)
    ).toBeInTheDocument();
  });

  it('stacks every applicable notice when several ride along on one conversion', async () => {
    mockJobs = [
      doneNotionJob({
        code: 'notion_blocks_forbidden',
        forbidden_blocks: 2,
        dropped_assets: 1,
        unsupported_blocks: { pdf: 4 },
      }),
    ];
    renderAt('/downloads');

    fireEvent.click(screen.getByRole('button', { name: /Conversion report/ }));
    expect(await screen.findByText(/2 parts of this page/)).toBeInTheDocument();
    // The modal names the image kind; the row keeps kind-neutral wording. Both
    // share "couldn't be downloaded", so exactly two dropped-asset notices show.
    expect(screen.getAllByText(/couldn't be downloaded/)).toHaveLength(2);
    expect(
      screen.getByText(/1 image couldn't be downloaded/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/1 file or image couldn't be downloaded/)
    ).toBeInTheDocument();
    expect(screen.getByText(/4 blocks on this page/)).toBeInTheDocument();
  });

  it('reports a clean conversion without a pill on a clean database row', async () => {
    mockJobs = [
      doneNotionJob(
        { code: 'notion_database_resolved', via_page_link_selfheal: false },
        { type: 'database' }
      ),
    ];
    renderAt('/downloads');

    expect(screen.queryByText(/skipped/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Conversion report' }));
    expect(
      await screen.findByText('Nothing was skipped: the whole page converted.')
    ).toBeInTheDocument();
  });

  it('prefers the stored report over the legacy signal when one exists', async () => {
    mockGetJobReport.mockResolvedValueOnce({
      summary: { blocks_seen: 52, cards_created: 34, blocks_skipped: 3 },
      entries: [
        {
          stage: 'block',
          reason_code: 'blocks_forbidden',
          human_reason: 'Blocks in parts of the page that are not shared',
          count: 3,
        },
      ],
    });
    mockJobs = [
      doneNotionJob({ code: 'notion_blocks_forbidden', forbidden_blocks: 3 }),
    ];
    renderAt('/downloads');

    fireEvent.click(screen.getByRole('button', { name: /Conversion report/ }));
    expect(
      await screen.findByText(/34 cards created, from 52 blocks/)
    ).toBeInTheDocument();
    expect(mockGetJobReport).toHaveBeenCalledWith('page-id');
  });

  it('closes the report from its close button', async () => {
    mockJobs = [
      doneNotionJob({ code: 'notion_blocks_forbidden', forbidden_blocks: 3 }),
    ];
    renderAt('/downloads');

    fireEvent.click(screen.getByRole('button', { name: /Conversion report/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(screen.queryByText(/3 parts of this page/)).not.toBeInTheDocument();
  });

  it('shows no report link on a failed job', () => {
    mockJobs = [
      doneNotionJob(
        { code: 'notion_blocks_forbidden', forbidden_blocks: 3 },
        { status: 'failed' }
      ),
    ];
    renderAt('/downloads');

    expect(
      screen.queryByRole('button', { name: /Conversion report/ })
    ).not.toBeInTheDocument();
  });

  it('shows no report link on a done upload job', () => {
    mockJobs = [doneNotionJob(null, { type: 'claude', title: 'Upload deck' })];
    renderAt('/downloads');

    expect(
      screen.queryByRole('button', { name: /Conversion report/ })
    ).not.toBeInTheDocument();
  });
});

describe('DownloadsPage missing-images notice on upload rows', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-18T12:00:00Z'));
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockJobs = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  const uploadRow = (
    overrides: Partial<(typeof mockUploads)[number]> = {}
  ) => ({
    id: 'u-html',
    size_mb: 1,
    owner: 1,
    key: 'notes.apkg',
    filename: 'notes.html',
    object_id: '',
    created_at: '2026-05-18T10:00:00Z',
    source: null,
    dropped_image_count: null,
    image_drop_reason: null,
    ...overrides,
  });

  it('shows the badge and the sub-row for a notion_html_no_folder upload', () => {
    mockUploads = [
      uploadRow({
        dropped_image_count: 2,
        image_drop_reason: 'notion_html_no_folder',
      }),
    ];
    renderAt('/downloads');

    expect(screen.getByText('Images missing')).toBeInTheDocument();
    expect(
      screen.getByText(
        /The file you uploaded is the HTML page from a Notion export/
      )
    ).toBeInTheDocument();
  });

  it('says how many cards an upload skipped for having no answer, after a reload', () => {
    mockUploads = [uploadRow({ empty_back_count: 3 })];
    renderAt('/downloads');

    expect(
      screen.getByText(
        /3 cards had no answer and were skipped, so they aren't in this deck/
      )
    ).toBeInTheDocument();
  });

  it('shows no empty-back notice for an upload that skipped nothing', () => {
    mockUploads = [uploadRow({ empty_back_count: null })];
    renderAt('/downloads');

    expect(screen.queryByText(/had no answer and/)).not.toBeInTheDocument();
  });

  it('shows nothing extra for an upload with no dropped images', () => {
    mockUploads = [uploadRow()];
    renderAt('/downloads');

    expect(screen.queryByText('Images missing')).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        /The file you uploaded is the HTML page from a Notion export/
      )
    ).not.toBeInTheDocument();
  });
});

describe('DownloadsPage Notion row partial and dropped-asset notices', () => {
  beforeEach(() => {
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
  });

  afterEach(() => {
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('shows the partial-deck notice on a truncated Notion done row', () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        download_key: 'deck.apkg',
        job_reason_failure: JSON.stringify({
          code: 'notion_truncated',
          blocks_converted: 100,
          sub_deck_rules_skipped: false,
        }),
      }),
    ];
    renderAt('/downloads');

    expect(
      screen.getByText(
        /Only part of this page converted, so the rest isn't in this deck\./
      )
    ).toBeInTheDocument();
  });

  it('shows the dropped-images notice on a Notion done row that dropped assets', () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        download_key: 'deck.apkg',
        job_reason_failure: JSON.stringify({
          code: 'notion_assets_dropped',
          dropped_assets: 3,
        }),
      }),
    ];
    renderAt('/downloads');

    expect(
      screen.getByText(
        /3 files or images couldn't be downloaded and aren't in this deck\./
      )
    ).toBeInTheDocument();
  });

  it('says an oversize asset on a Notion done row was too large, not expired', () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        download_key: 'deck.apkg',
        job_reason_failure: JSON.stringify({
          code: 'notion_assets_dropped',
          dropped_assets: 1,
          oversized_assets: 1,
        }),
      }),
    ];
    renderAt('/downloads');

    expect(
      screen.getByText(
        /1 file or image is too large or too slow to download, so it isn't in this deck\./
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/most likely expired/)).not.toBeInTheDocument();
  });

  it('shows neither notice for a clean Notion done row', () => {
    mockJobs = [
      buildJob({
        status: 'done',
        type: 'page',
        download_key: 'deck.apkg',
        job_reason_failure: null,
      }),
    ];
    renderAt('/downloads');

    expect(
      screen.queryByText(
        /Only part of this page converted, so the rest isn't in this deck\./
      )
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/couldn't be downloaded and aren't in this deck/)
    ).not.toBeInTheDocument();
  });
});

describe('DownloadsPage empty-back notice event', () => {
  let trackedEvents: { name: string; props: Record<string, unknown> }[] = [];
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const page = () => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/downloads']}>
        <DownloadsPage setError={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const emptyBackEvents = () =>
    trackedEvents
      .filter((event) => event.name === 'empty_back_notice_shown')
      .map((event) => event.props);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-20T12:00:00Z'));
    trackedEvents = [];
    forgetNoticesShownThisLoad();
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    globalThis.fetch = vi
      .fn()
      .mockImplementation((url: string, init?: RequestInit) => {
        if (url === '/api/events/track') {
          trackedEvents.push(JSON.parse((init?.body as string) ?? '{}'));
        }
        return Promise.resolve(new Response(null, { status: 200 }));
      });
    mockJobs = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  const uploadWithEmptyBacks = (key: string) => ({
    id: `id-${key}`,
    size_mb: 1,
    owner: 1,
    key,
    filename: 'notes.csv',
    object_id: '',
    created_at: '2026-11-20T10:00:00Z',
    source: null,
    dropped_image_count: null,
    image_drop_reason: null,
    empty_back_count: 3,
  });

  it('tracks an upload row notice once across polls, filter changes and a revisit', () => {
    mockUploads = [uploadWithEmptyBacks('poll-revisit.apkg')];
    const { rerender, unmount } = render(page());

    mockUploads = mockUploads.map((upload) => ({ ...upload }));
    rerender(page());
    fireEvent.click(screen.getByRole('button', { name: 'In progress' }));
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    unmount();
    render(page());

    expect(screen.getByText(/3 cards had no answer/)).toBeInTheDocument();
    expect(emptyBackEvents()).toEqual([
      { empty_back_count: 3, surface: 'downloads_row' },
    ]);
  });

  it('tracks each upload row that shows the notice', () => {
    mockUploads = [
      uploadWithEmptyBacks('first-row.apkg'),
      uploadWithEmptyBacks('second-row.apkg'),
    ];
    render(page());

    expect(emptyBackEvents()).toHaveLength(2);
  });

  it('tracks a Notion row notice once across a filter change and a revisit', () => {
    mockUploads = [];
    mockJobs = [
      buildJob({
        id: 9101 as JobsId,
        status: 'done',
        type: 'page',
        download_key: 'deck.apkg',
        card_count: 20,
        empty_back_count: 2,
      }),
    ];
    const { unmount } = render(page());

    fireEvent.click(screen.getByRole('button', { name: 'Failed' }));
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    unmount();
    render(page());

    expect(emptyBackEvents()).toEqual([{ empty_back_count: 2 }]);
  });

  const notionConversion = (
    uploadId: number,
    overrides: Partial<JobResponse> = {}
  ) =>
    buildJob({
      id: 9202 as JobsId,
      status: 'done',
      type: 'page',
      download_key: `deck-${uploadId}.apkg`,
      upload_id: uploadId,
      card_count: 20,
      empty_back_count: 2,
      ...overrides,
    });

  it('tracks the notice again when the same Notion page is converted again', () => {
    mockUploads = [];
    mockJobs = [notionConversion(501)];
    const { rerender } = render(page());

    mockJobs = [
      notionConversion(501, { status: 'started', download_key: null }),
    ];
    rerender(page());
    mockJobs = [notionConversion(502)];
    rerender(page());

    expect(emptyBackEvents()).toEqual([
      { empty_back_count: 2 },
      { empty_back_count: 2 },
    ]);
  });

  it('tracks a mounted Notion row once when its count changes, and again for a new conversion', () => {
    mockUploads = [];
    mockJobs = [notionConversion(601)];
    const { rerender } = render(page());

    mockJobs = [notionConversion(601, { empty_back_count: 4 })];
    rerender(page());
    expect(emptyBackEvents()).toEqual([{ empty_back_count: 2 }]);

    mockJobs = [notionConversion(602, { empty_back_count: 4 })];
    rerender(page());
    expect(emptyBackEvents()).toEqual([
      { empty_back_count: 2 },
      { empty_back_count: 4 },
    ]);
  });
});

describe('DownloadsPage image-drop, thin-deck and cherry-skipped notice events', () => {
  let trackedEvents: { name: string; props: Record<string, unknown> }[] = [];
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const page = () => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/downloads']}>
        <DownloadsPage setError={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const eventsNamed = (name: string) =>
    trackedEvents
      .filter((event) => event.name === name)
      .map((event) => event.props);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-20T12:00:00Z'));
    trackedEvents = [];
    forgetNoticesShownThisLoad();
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    globalThis.fetch = vi
      .fn()
      .mockImplementation((url: string, init?: RequestInit) => {
        if (url === '/api/events/track') {
          trackedEvents.push(JSON.parse((init?.body as string) ?? '{}'));
        }
        return Promise.resolve(new Response(null, { status: 200 }));
      });
    mockJobs = [];
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  const remountAcrossFilterAndRevisit = () => {
    const { unmount } = render(page());
    fireEvent.click(screen.getByRole('button', { name: 'Failed' }));
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    unmount();
    render(page());
  };

  const notionConversion = (
    uploadId: number,
    overrides: Partial<JobResponse> = {}
  ) =>
    buildJob({
      id: 9303 as JobsId,
      status: 'done',
      type: 'page',
      download_key: `deck-${uploadId}.apkg`,
      upload_id: uploadId,
      card_count: 20,
      ...overrides,
    });

  const droppedAssets = (count: number) =>
    JSON.stringify({ code: 'notion_assets_dropped', dropped_assets: count });

  it('tracks an upload row image-drop notice once across a filter change and a revisit', () => {
    mockUploads = [
      {
        id: 'id-images.apkg',
        size_mb: 1,
        owner: 1,
        key: 'images.apkg',
        filename: 'notes.html',
        object_id: '',
        created_at: '2026-11-20T10:00:00Z',
        source: null,
        dropped_image_count: 2,
        image_drop_reason: 'notion_html_no_folder',
        empty_back_count: null,
      },
    ];

    remountAcrossFilterAndRevisit();

    expect(eventsNamed('image_drop_notice_shown')).toEqual([
      {
        dropped_count: 2,
        source: 'notionHtml',
        expired_count: 0,
        surface: 'downloads_row',
        reason: 'notion_html_no_folder',
      },
    ]);
  });

  it('tracks the image-drop and empty-back notices on the same upload row once each', () => {
    mockUploads = [
      {
        id: 'id-both.apkg',
        size_mb: 1,
        owner: 1,
        key: 'both.apkg',
        filename: 'notes.txt',
        object_id: '',
        created_at: '2026-11-20T10:00:00Z',
        source: null,
        dropped_image_count: 1,
        image_drop_reason: 'plain_text_fallback',
        empty_back_count: 3,
      },
    ];

    remountAcrossFilterAndRevisit();

    expect(eventsNamed('image_drop_notice_shown')).toHaveLength(1);
    expect(eventsNamed('empty_back_notice_shown')).toHaveLength(1);
  });

  it('tracks a Notion row image-drop notice once across a filter change and a revisit', () => {
    mockJobs = [
      notionConversion(701, { job_reason_failure: droppedAssets(3) }),
    ];

    remountAcrossFilterAndRevisit();

    expect(eventsNamed('image_drop_notice_shown')).toEqual([
      {
        dropped_count: 3,
        source: 'notionAsset',
        expired_count: 0,
        surface: 'downloads_row',
        reason: null,
      },
    ]);
  });

  it('tracks a Notion row thin-deck notice once across a filter change and a revisit', () => {
    mockJobs = [notionConversion(702, { card_count: 3, empty_back_count: 5 })];

    remountAcrossFilterAndRevisit();

    expect(eventsNamed('thin_deck_notice_shown')).toEqual([
      { reason: 'emptyToggles', cards: 3, skipped: 5, surface: 'downloads' },
    ]);
  });

  it('tracks a Notion row cherry-skipped notice once across a filter change and a revisit', () => {
    mockJobs = [notionConversion(703, { cherry_skipped_count: 4 })];

    remountAcrossFilterAndRevisit();

    expect(eventsNamed('cherry_skipped_notice_shown')).toEqual([
      { skipped: 4, returnTo: '/downloads' },
    ]);
  });

  it('tracks each different notice on the same Notion row once', () => {
    mockJobs = [
      notionConversion(704, {
        empty_back_count: 2,
        cherry_skipped_count: 4,
        job_reason_failure: droppedAssets(3),
      }),
    ];

    remountAcrossFilterAndRevisit();

    expect(eventsNamed('empty_back_notice_shown')).toHaveLength(1);
    expect(eventsNamed('cherry_skipped_notice_shown')).toHaveLength(1);
    expect(eventsNamed('image_drop_notice_shown')).toHaveLength(1);
  });

  it('tracks the thin-deck, cherry-skipped and image-drop notices again when the same Notion page is converted again', () => {
    const conversion = (uploadId: number) =>
      notionConversion(uploadId, {
        card_count: 3,
        empty_back_count: 5,
        cherry_skipped_count: 4,
        job_reason_failure: droppedAssets(3),
      });
    mockJobs = [conversion(801)];
    const { rerender } = render(page());

    mockJobs = [
      notionConversion(801, { status: 'started', download_key: null }),
    ];
    rerender(page());
    mockJobs = [conversion(802)];
    rerender(page());

    expect(eventsNamed('thin_deck_notice_shown')).toHaveLength(2);
    expect(eventsNamed('cherry_skipped_notice_shown')).toHaveLength(2);
    expect(eventsNamed('image_drop_notice_shown')).toHaveLength(2);
  });
});

describe('DownloadsPage column mapping submit', () => {
  const ambiguousDatabaseJob = () =>
    buildJob({
      status: 'failed',
      type: 'database',
      object_id: 'database-id',
      title: 'Vocabulary',
      job_reason_failure:
        'COLUMNS_AMBIGUOUS:{"columns":["Term","Definition","Notes"]}',
    });

  const renderWithSetError = (setError: (error: unknown) => void) =>
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MemoryRouter initialEntries={['/downloads']}>
          <DownloadsPage setError={setError} />
        </MemoryRouter>
      </QueryClientProvider>
    );

  const submitMapping = () => {
    fireEvent.click(
      screen.getByRole('button', { name: /Show failure reason/i })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Map columns' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Convert with this mapping' })
    );
  };

  beforeEach(() => {
    mockJobs = [ambiguousDatabaseJob()];
    mockUploads = [];
    mockDropboxUploads = [];
    mockGoogleDriveUploads = [];
    mockConvert.mockReset();
    mockRefreshJobs.mockClear();
  });

  it('shows the one-at-a-time notice when a free column mapping submit is refused with 402', async () => {
    mockConvert.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          reason: 'free_plan_one_at_a_time',
          code: 'free_plan_one_at_a_time',
        }),
        { status: 402, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const setError = vi.fn();
    renderWithSetError(setError);

    submitMapping();

    await waitFor(() => expect(setError).toHaveBeenCalledTimes(1));
    const notice = setError.mock.calls[0][0] as Error;
    expect(notice).toBeInstanceOf(UserNotice);
    expect(notice.message).toBe(
      'Free plan converts one page at a time. Wait for the current one to finish, then try again.'
    );
    expect(mockConvert).toHaveBeenCalledWith(
      'database-id',
      'database',
      'Vocabulary',
      { frontField: 'Term', backField: 'Definition' }
    );
  });

  it('refreshes the list with no notice when a column mapping submit is accepted', async () => {
    mockConvert.mockResolvedValueOnce(
      new Response(JSON.stringify({ jobId: 2 }), { status: 202 })
    );
    const setError = vi.fn();
    renderWithSetError(setError);

    submitMapping();

    await waitFor(() => expect(mockRefreshJobs).toHaveBeenCalledTimes(1));
    expect(setError).not.toHaveBeenCalled();
  });
});
