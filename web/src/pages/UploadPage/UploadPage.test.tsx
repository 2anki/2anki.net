import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { AiGiftStatus } from '../../lib/backend/aiGift';
import type { AiProvidersSession } from '../../lib/aiProvider/aiProviders';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

import i18n from '../../lib/i18n';
import { formatGiftDate } from '../../components/AiGift/formatGiftDate';
import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import {
  canonicalHrefs,
  withPrerenderedCanonical,
} from '../../test/prerenderedCanonical';
import { UploadPage } from './UploadPage';
import pageStyles from './UploadPage.module.css';
import giftCardStyles from './components/AiGiftUploadCard/AiGiftUploadCard.module.css';

let startPassDeck: (() => void) | undefined;
let reportConverting: ((converting: boolean) => void) | undefined;
vi.mock('./components/UploadForm/UploadForm', () => ({
  default: ({
    onPassDeckStarted,
    onConvertingChange,
    aiOn,
  }: {
    onPassDeckStarted?: () => void;
    onConvertingChange?: (converting: boolean) => void;
    aiOn?: boolean;
  }) => {
    startPassDeck = onPassDeckStarted;
    reportConverting = onConvertingChange;
    return <div data-testid="upload-form-stub" data-ai-on={String(aiOn)} />;
  },
}));

vi.mock('./components/ExploreCard/ExploreCard', () => ({
  ExploreCard: () => <div data-testid="explore-card-stub" />,
}));

const trackMock = vi.fn();
vi.mock('../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => trackMock(...args),
}));

const scheduleSyncMock = vi.fn();
vi.mock('../../lib/data_layer/userPreferencesSync', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../lib/data_layer/userPreferencesSync')
  >()),
  scheduleSync: (...args: unknown[]) => scheduleSyncMock(...args),
}));

type FakeUser = {
  id?: number;
  email?: string;
  created_at?: string | null;
  onboarded_at?: string | null;
} | null;

let fakeUser: FakeUser = null;
let fakeLocals:
  | {
      patreon?: boolean;
      subscriber?: boolean;
      passKind?: string | null;
      planSource?: string | null;
      subscriptionInfo?: { email?: string };
    }
  | undefined;
let fakeFeatures: Record<string, boolean> | undefined;
let fakeAiProviders: AiProvidersSession | undefined;
let fakeLocalsLoading = false;
let fakeClaudeCardsByDefault: boolean | undefined;
const reportPurchaseConversion = vi.fn();
const replayPendingPurchaseConversions = vi.fn();
const storePassToken = vi.fn();
let fakePassToken: string | null = null;
vi.mock('../../lib/anonymousPass', () => ({
  storePassToken: (...args: unknown[]) => storePassToken(...args),
  getStoredPassToken: () => fakePassToken,
}));
vi.mock('../../lib/analytics/reportPurchaseConversion', () => ({
  reportPurchaseConversion: (...args: unknown[]) =>
    reportPurchaseConversion(...args),
  replayPendingPurchaseConversions: (...args: unknown[]) =>
    replayPendingPurchaseConversions(...args),
}));
let fakeGift: AiGiftStatus | null = null;
vi.mock('../../lib/hooks/useAiGift', () => ({
  AI_GIFT_QUERY_KEY: ['aiGift'],
  useAiGift: () => fakeGift,
}));
vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data:
      fakeUser == null && fakeFeatures == null
        ? undefined
        : {
            user: fakeUser ?? undefined,
            locals: fakeLocals,
            features: fakeFeatures,
            aiProviders: fakeAiProviders,
            claudeCardsByDefault: fakeClaudeCardsByDefault,
          },
    isLoading: fakeLocalsLoading,
    error: null,
    isError: false,
    refetch: () => {},
  }),
}));

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location-search">{location.search}</output>;
}

const buildPage = (entry: string, queryClient: QueryClient) => (
  <HelmetProvider>
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <LocationProbe />
        <Routes>
          <Route
            path="/upload"
            element={<UploadPage setErrorMessage={() => {}} />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  </HelmetProvider>
);

const renderPage = (entry = '/upload') => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const result = render(buildPage(entry, queryClient));
  return {
    ...result,
    rerenderPage: () => result.rerender(buildPage(entry, queryClient)),
  };
};

const renderPageWithSession = (
  sessionKey: string,
  sessionValue: string | null
) => {
  if (sessionValue == null) {
    globalThis.sessionStorage.removeItem(sessionKey);
  } else {
    globalThis.sessionStorage.setItem(sessionKey, sessionValue);
  }
  return renderPage();
};

describe('UploadPage header', () => {
  beforeEach(() => {
    globalThis.sessionStorage.clear();
  });

  it('renders an h1 page title that says the notes become Anki flashcards', () => {
    renderPage();
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Turn your notes into Anki flashcards',
      })
    ).toBeInTheDocument();
  });

  it('renders the page subtitle saying the cards come from the structure already written', () => {
    renderPage();
    expect(
      screen.getByText(
        '2anki makes the cards from the structure you already wrote: toggles, headings, lists, and table columns. You get a deck that opens in Anki.'
      )
    ).toBeInTheDocument();
  });
});

describe('UploadPage one centred column', () => {
  const NOTION_HELP = '/documentation/start-here/upload-a-file/';

  const column = (container: HTMLElement) => {
    const found = container.querySelector<HTMLElement>(
      `.${CSS.escape(pageStyles.column)}`
    );
    if (found == null) throw new Error('page column not rendered');
    return found;
  };
  const linkRow = () => {
    const found = screen
      .getByText('Coming from Notion?', { selector: 'span' })
      .closest<HTMLElement>(`.${CSS.escape(pageStyles.linkRow)}`);
    if (found == null) throw new Error('link row not rendered');
    return found;
  };
  const follows = (first: Element, second: Element) =>
    first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING;

  beforeEach(() => {
    globalThis.sessionStorage.clear();
    globalThis.localStorage.clear();
    fakeUser = null;
    fakeLocals = undefined;
    fakeFeatures = {};
    fakeGift = null;
  });

  afterEach(() => {
    fakeFeatures = undefined;
    fakeUser = null;
    fakeLocals = undefined;
  });

  it.each([
    ['closed', null],
    [
      'open',
      {
        state: 'open',
        credits: 100,
        hasCredits: false,
        validDays: 7,
        endsAt: '2027-01-02T12:00:00.000Z',
        claimsCloseAt: '2026-12-31T12:00:00.000Z',
        feedbackDue: false,
      } satisfies AiGiftStatus,
    ],
  ])(
    'puts the header, the upload form, the Claude checkbox, the links, how it works, the explore card and the support line in the column with the gift %s',
    (_state, gift) => {
      fakeGift = gift;
      const { container } = renderPage();
      const inColumn = within(column(container));

      expect(inColumn.getByRole('heading', { level: 1 })).toBeInTheDocument();
      expect(inColumn.getByTestId('upload-form-stub')).toBeInTheDocument();
      expect(
        inColumn.getByRole('checkbox', { name: 'Let AI write the cards' })
      ).toBeInTheDocument();
      expect(
        inColumn.getByText('Coming from Notion?', { selector: 'span' })
      ).toBeInTheDocument();
      expect(inColumn.getByTestId('explore-card-stub')).toBeInTheDocument();
      expect(
        inColumn.getByRole('heading', { level: 2, name: 'How it works' })
      ).toBeInTheDocument();
      expect(
        inColumn.getByRole('region', { name: 'Contact us' })
      ).toBeInTheDocument();
    }
  );

  it('sets the header at the inline start with a serif title and a subtitle under 720px', () => {
    renderPage();
    const title = screen.getByRole('heading', { level: 1 });
    const header = title.closest('header');
    const subtitle = screen.getByText(
      /2anki makes the cards from the structure/
    );
    const pageCss = readFileSync(
      join(__dirname, 'UploadPage.module.css'),
      'utf8'
    );
    const headerRule = /\.header\s*\{([^}]*)\}/.exec(pageCss)?.[1];
    const titleRule = /\.title\s*\{([^}]*)\}/.exec(pageCss)?.[1];
    const subtitleRule = /\.subtitle\s*\{([^}]*)\}/.exec(pageCss)?.[1];

    expect(header).toHaveClass(pageStyles.header);
    expect(title).toHaveClass(pageStyles.title);
    expect(subtitle).toHaveClass(pageStyles.subtitle);
    expect(headerRule).toMatch(/text-align:\s*start/);
    expect(titleRule).toMatch(/font-family:\s*var\(--font-display\)/);
    expect(subtitleRule).toMatch(/max-width:\s*45rem/);
  });

  it('keeps the column at 1120px and lets the drop zone fill it', () => {
    const pageCss = readFileSync(
      join(__dirname, 'UploadPage.module.css'),
      'utf8'
    );
    const columnRule = /\.column\s*\{([^}]*)\}/.exec(pageCss)?.[1];

    expect(columnRule).toMatch(/max-width:\s*1120px/);
    expect(columnRule).toMatch(/--upload-zone-max-width:\s*none/);
  });

  it('shows one quiet link row under the Claude checkbox with the Notion export help', () => {
    renderPage();
    const row = within(linkRow());

    expect(
      row.getByRole('link', { name: 'How to export your pages.' })
    ).toHaveAttribute('href', NOTION_HELP);
    expect(row.queryByRole('link', { name: 'Card options' })).toBeNull();
    expect(
      follows(
        screen.getByRole('checkbox', { name: 'Let AI write the cards' }),
        linkRow()
      )
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('ends the settings row under the drop zone with the card options link', () => {
    renderPage();
    const cardOptions = screen.getByRole('link', { name: 'Card options' });
    const settingsRow = cardOptions.closest<HTMLElement>(
      '.' + CSS.escape(pageStyles.settingsRow)
    );
    if (settingsRow == null) throw new Error('settings row not rendered');

    expect(cardOptions).toHaveAttribute('href', '/card-options');
    expect(
      within(settingsRow).getByRole('checkbox', {
        name: 'Let AI write the cards',
      })
    ).toBeInTheDocument();
    expect(follows(screen.getByTestId('upload-form-stub'), settingsRow)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it('keeps the signed-in sections in their order inside the column', async () => {
    fakeUser = { id: 42, email: 'reader@example.com' };
    fakeLocals = { patreon: false, subscriber: false };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        sources: [
          {
            id: 'a1',
            title: 'A recent Notion page',
            type: 'notion',
            updatedAt: '2026-11-28T10:00:00.000Z',
            convertUrl: '/upload?source=a1',
          },
        ],
      }),
    })) as unknown as typeof fetch;
    try {
      const { container } = renderPage();
      const inColumn = within(column(container));
      const recent = await inColumn.findByRole('region', { name: 'Recent' });
      expect(
        inColumn.getByRole('heading', {
          level: 1,
          name: i18n.t('nav.makeFlashcards'),
        })
      ).toBeInTheDocument();
      const order = [
        inColumn.getByRole('heading', { level: 1 }),
        inColumn.getByTestId('upload-form-stub'),
        inColumn.getByText('AI is off'),
        linkRow(),
        recent,
        inColumn.getByRole('heading', { level: 2, name: 'How it works' }),
        inColumn.getByTestId('explore-card-stub'),
      ];

      for (let i = 1; i < order.length; i++) {
        expect(follows(order[i - 1], order[i])).toBe(
          Node.DOCUMENT_POSITION_FOLLOWING
        );
      }
      expect(
        screen.queryByRole('checkbox', { name: 'Let AI write the cards' })
      ).not.toBeInTheDocument();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('UploadPage how it works', () => {
  const howItWorks = () => {
    const section = screen
      .getByRole('heading', { level: 2, name: 'How it works' })
      .closest('section');
    if (section == null) throw new Error('how it works section not found');
    return section;
  };

  beforeEach(() => {
    globalThis.sessionStorage.clear();
  });

  it('leaves the file deletion line to the drop zone', () => {
    renderPage();

    expect(howItWorks()).not.toHaveTextContent(
      'Files are deleted after 2 hours.'
    );
  });

  it('shows the three steps with the short step 1 body', () => {
    renderPage();
    const section = within(howItWorks());

    expect(section.getByText('Drop or choose a file')).toBeInTheDocument();
    expect(
      section.getByText(
        'Each Notion toggle becomes a card. In a Word file, each heading becomes a card front.'
      )
    ).toBeInTheDocument();
    expect(section.getByText('Your deck is built')).toBeInTheDocument();
    expect(section.getByText('Open in Anki')).toBeInTheDocument();
  });

  it('leaves the Notion export link to the link row', () => {
    renderPage();

    expect(within(howItWorks()).queryByRole('link')).not.toBeInTheDocument();
    expect(
      screen.getAllByRole('link', { name: 'How to export your pages.' })
    ).toHaveLength(1);
  });

  it('lays the steps out in three columns that stack below 640px', () => {
    renderPage();
    const pageCss = readFileSync(
      join(__dirname, 'UploadPage.module.css'),
      'utf8'
    );
    const stepsRules = [...pageCss.matchAll(/\.steps\s*\{([^}]*)\}/g)].map(
      (match) => match[1]
    );
    const narrow =
      /@media \(max-width: 640px\)\s*\{\s*\.steps\s*\{([^}]*)\}/.exec(
        pageCss
      )?.[1];

    expect(
      howItWorks().querySelector(`.${CSS.escape(pageStyles.steps)}`)
    ).not.toBeNull();
    expect(stepsRules[0]).toMatch(/grid-template-columns:\s*repeat\(3, 1fr\)/);
    expect(stepsRules[0]).toMatch(/gap:\s*var\(--space-6\)/);
    expect(narrow).toMatch(/grid-template-columns:\s*1fr/);
  });
});

describe('UploadPage explore card', () => {
  beforeEach(() => {
    globalThis.sessionStorage.clear();
  });

  it('renders the ExploreCard after how it works', () => {
    renderPage();
    const heading = screen.getByRole('heading', {
      level: 2,
      name: 'How it works',
    });

    expect(
      heading.compareDocumentPosition(screen.getByTestId('explore-card-stub')) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});

describe('UploadPage AI status row on the column edge', () => {
  beforeEach(() => {
    globalThis.sessionStorage.clear();
    fakeUser = { id: 42, email: 'reader@example.com' };
    fakeLocals = { patreon: false, subscriber: false };
  });

  afterEach(() => {
    fakeUser = null;
    fakeLocals = undefined;
  });

  it('sets the AI status in the settings row and does not draw AI off as a warning', () => {
    renderPage();
    const label = screen.getByText('AI is off');
    const row = label.closest('[role="status"]');

    expect(row).toHaveClass(pageStyles.aiStatusRow);
    expect(
      row?.closest('.' + CSS.escape(pageStyles.settingsRow))
    ).not.toBeNull();
    expect(label).toHaveClass(pageStyles.aiStateLabel);
    expect(label.className).not.toMatch(/badgeWarning/);
  });
});

describe('UploadPage leaves the Word rules to the docs', () => {
  it('does not list the Word parsing rules in step 1', () => {
    renderPage();

    expect(
      screen.queryByText(/strikethrough text on a card becomes an Anki tag/i)
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/each bullet under a heading becomes its own card/i)
    ).not.toBeInTheDocument();
  });
});

describe('UploadPage AI badge anon link', () => {
  it('links to /login?redirect=/card-options so user lands on card options after sign-in', () => {
    renderPage();
    const link = screen.getByRole('link', { name: /sign in to turn on AI/i });
    expect(link).toHaveAttribute('href', '/login?redirect=/card-options');
  });
});

describe('UploadPage AI badge placement', () => {
  beforeEach(() => {
    globalThis.sessionStorage.clear();
  });

  it('renders the AI status in the settings row right under the upload form', () => {
    renderPage();
    const uploadForm = screen.getByTestId('upload-form-stub');
    const badge = screen
      .getByRole('link', { name: /sign in to turn on AI/i })
      .closest('[role="status"]') as HTMLElement;
    expect(badge).toBeInTheDocument();
    expect(
      uploadForm.compareDocumentPosition(badge) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});

describe('UploadPage AI badge while user locals load', () => {
  beforeEach(() => {
    fakeUser = null;
    fakeLocals = undefined;
    fakeFeatures = undefined;
    fakeLocalsLoading = true;
    globalThis.localStorage.clear();
  });

  afterEach(() => {
    fakeLocalsLoading = false;
    delete document.documentElement.dataset.auth;
  });

  it('shows the AI choice from the first render for a visitor with no session', () => {
    renderPage();
    expect(screen.getByLabelText('Let AI write the cards')).not.toBeChecked();
    expect(
      screen.queryByRole('link', { name: /sign in to turn on AI/i })
    ).not.toBeInTheDocument();
  });

  it('keeps the visitor saved choice while locals load', () => {
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    renderPage();
    expect(screen.getByLabelText('Let AI write the cards')).toBeChecked();
  });

  it('holds the signed-in badge space hidden when the page is marked signed in', () => {
    document.documentElement.dataset.auth = '1';
    const { container } = renderPage();
    const badge = container.querySelector('[role="status"]');
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: i18n.t('nav.makeFlashcards'),
      })
    ).toBeInTheDocument();
    expect(badge).toHaveAttribute('aria-hidden', 'true');
    expect(
      screen.queryByLabelText('Let AI write the cards')
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /sign in to turn on AI/i })
    ).not.toBeInTheDocument();
  });
});

describe('UploadPage AI toggle', () => {
  beforeEach(() => {
    trackMock.mockClear();
    scheduleSyncMock.mockClear();
    fakeUser = null;
    fakeLocals = undefined;
    fakeFeatures = undefined;
    globalThis.localStorage.clear();
    globalThis.sessionStorage.clear();
  });

  afterEach(() => {
    fakeUser = null;
    fakeLocals = undefined;
    fakeFeatures = undefined;
    globalThis.localStorage.clear();
  });

  it('shows a signed-out visitor one unticked Claude checkbox, with no radios and no consent line yet', () => {
    fakeUser = null;
    fakeFeatures = {};
    renderPage();
    expect(
      screen.getByRole('checkbox', { name: 'Let AI write the cards' })
    ).not.toBeChecked();
    expect(screen.queryAllByRole('radio')).toEqual([]);
    expect(
      screen.queryByText(/goes to Anthropic's API/)
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText('Generate flashcards with AI')
    ).not.toBeInTheDocument();
  });

  it('records the upload page as the surface when the visitor picks Claude', () => {
    fakeUser = null;
    fakeFeatures = {};
    trackMock.mockClear();
    renderPage();
    fireEvent.click(screen.getByLabelText('Let AI write the cards'));
    expect(trackMock).toHaveBeenCalledWith('upload_ai_turned_on', {
      surface: 'upload',
    });
  });

  it('syncs the AI preference to the server so it follows the user across devices', async () => {
    fakeUser = { id: 42 };
    fakeLocals = { patreon: true, subscriber: false };
    renderPage();
    const toggle = screen.getByRole('button', { name: /turn ai on/i });
    toggle.click();
    await waitFor(() => {
      expect(globalThis.localStorage.getItem('claude-ai-flashcards')).toBe(
        'true'
      );
    });
    expect(scheduleSyncMock).toHaveBeenCalled();
  });

  it('shows an upgrade link and no toggle for a signed-in non-paying user', async () => {
    fakeUser = { id: 42 };
    fakeLocals = { patreon: false, subscriber: false };
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    renderPage();
    const upgrade = await screen.findByRole('link', {
      name: /upgrade to write cards with ai/i,
    });
    expect(upgrade).toHaveAttribute('href', '/pricing/');
    expect(
      screen.queryByRole('button', { name: /turn ai (on|off)/i })
    ).not.toBeInTheDocument();
  });

  it('turns AI on when a paying user clicks the off toggle', async () => {
    fakeUser = { id: 42 };
    fakeLocals = { patreon: true, subscriber: false };
    renderPage();
    const toggle = screen.getByRole('button', { name: /turn ai on/i });
    toggle.click();
    await waitFor(() => {
      expect(globalThis.localStorage.getItem('claude-ai-flashcards')).toBe(
        'true'
      );
    });
    expect(
      screen.getByRole('button', { name: /turn ai off/i })
    ).toBeInTheDocument();
    expect(callsFor('upload_ai_turned_on')).toHaveLength(1);
  });

  it('turns AI off when a paying user clicks the on toggle', async () => {
    fakeUser = { id: 42 };
    fakeLocals = { patreon: false, subscriber: true };
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    renderPage();
    const toggle = screen.getByRole('button', { name: /turn ai off/i });
    toggle.click();
    await waitFor(() => {
      expect(globalThis.localStorage.getItem('claude-ai-flashcards')).toBe(
        'false'
      );
    });
    expect(
      screen.getByRole('button', { name: /turn ai on/i })
    ).toBeInTheDocument();
    expect(callsFor('upload_ai_turned_off')).toHaveLength(1);
  });

  it('turns AI on from the inline "Turn on AI cards" button in the off state', async () => {
    fakeUser = { id: 42 };
    fakeLocals = { patreon: true, subscriber: false };
    renderPage();
    const turnOn = screen.getByRole('button', {
      name: /turn on ai cards/i,
    });
    turnOn.click();
    await waitFor(() => {
      expect(globalThis.localStorage.getItem('claude-ai-flashcards')).toBe(
        'true'
      );
    });
    expect(
      screen.getByRole('button', { name: /turn ai off/i })
    ).toBeInTheDocument();
    expect(callsFor('upload_ai_turned_on')).toHaveLength(1);
  });
});

describe('UploadPage AI cards on by default for PDFs and PowerPoint', () => {
  beforeEach(() => {
    trackMock.mockClear();
    fakeUser = { id: 42 };
    fakeLocals = { patreon: false, subscriber: true };
    fakeFeatures = undefined;
    fakeClaudeCardsByDefault = true;
    globalThis.localStorage.clear();
    globalThis.sessionStorage.clear();
  });

  afterEach(() => {
    fakeUser = null;
    fakeLocals = undefined;
    fakeClaudeCardsByDefault = undefined;
    globalThis.localStorage.clear();
  });

  it('shows the plain off badge when two pages make one card is on', () => {
    globalThis.localStorage.setItem('pdf-page-pairs', 'true');
    renderPage();

    expect(screen.queryByText('AI is on for PDF and PowerPoint')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Turn on AI cards' })
    ).toBeInTheDocument();
  });

  it('tells a paying account with no AI choice that AI writes PDF and PowerPoint cards', () => {
    globalThis.localStorage.setItem('claude-ai-flashcards', 'false');
    renderPage();

    expect(
      screen.getByRole('button', { name: /turn ai off/i })
    ).toHaveTextContent('AI is on for PDF and PowerPoint');
    expect(
      screen.getByText(
        /AI writes them when you upload only PDF or PowerPoint files/
      )
    ).toBeInTheDocument();
  });

  it('records a deliberate off when the account turns it off from the badge', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /turn ai off/i }));

    await waitFor(() => {
      expect(globalThis.localStorage.getItem('claude-ai-flashcards')).toBe(
        'false'
      );
    });
    expect(globalThis.localStorage.getItem('ai-choice-at')).toMatch(/^\d+$/);
    expect(
      screen.getByRole('button', { name: /turn ai on/i })
    ).toHaveTextContent('AI is off');
    expect(callsFor('upload_ai_turned_off')).toHaveLength(1);
  });

  it('shows AI off once this browser recorded the off choice', () => {
    globalThis.localStorage.setItem('claude-ai-flashcards', 'false');
    globalThis.localStorage.setItem('ai-choice-at', '1762300000');
    renderPage();

    expect(
      screen.getByRole('button', { name: /turn ai on/i })
    ).toHaveTextContent('AI is off');
  });

  it('shows AI off when the account chose off on another device', () => {
    fakeClaudeCardsByDefault = false;
    renderPage();

    expect(
      screen.getByRole('button', { name: /turn ai on/i })
    ).toHaveTextContent('AI is off');
  });

  it('records the choice when a paying account turns AI on', async () => {
    fakeClaudeCardsByDefault = false;
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /turn ai on/i }));

    await waitFor(() => {
      expect(globalThis.localStorage.getItem('ai-choice-at')).toMatch(/^\d+$/);
    });
  });

  it('puts the offer in the upload card and drops the AI badge row for an account the gift pays for', async () => {
    fakeLocals = { patreon: false, subscriber: false };
    fakeGift = {
      state: 'open',
      credits: 100,
      hasCredits: true,
      validDays: 7,
      endsAt: '2026-12-04T22:00:00.000Z',
      feedbackDue: false,
      claudeDefaultForPdf: true,
      nextUploadUsesCredits: true,
      switchOnByDefault: true,
    };
    renderPage();

    expect(
      await screen.findByRole('button', { name: 'As written' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', {
        name: /upgrade to write cards with ai/i,
      })
    ).toBeNull();
    expect(
      screen.getByText('Holiday special: 100 free credits left')
    ).toBeInTheDocument();
    fakeGift = null;
  });

  it('keeps the AI badge row and no card for a paying account', async () => {
    fakeLocals = { patreon: false, subscriber: true };
    fakeGift = { state: 'closed', feedbackDue: false };
    renderPage();

    expect(screen.getAllByRole('status').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'As written' })).toBeNull();
    fakeGift = null;
  });

  it('lets the upload card carry the switch for an account with gift credits, so the page shows no second Claude switch', async () => {
    fakeLocals = { patreon: false, subscriber: false };
    fakeGift = {
      state: 'claimed',
      credits: 80,
      hasCredits: true,
      expiresAt: '2026-11-27T12:00:00.000Z',
      firstUsed: true,
      validDays: 7,
      endsAt: '2026-12-04T22:00:00.000Z',
      feedbackDue: false,
      nextUploadUsesCredits: true,
      switchOnByDefault: true,
      claudeDefaultForPdf: true,
    };
    renderPage();

    expect(
      await screen.findByText('Holiday special: 80 free credits left')
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /turn ai (on|off)/i })
    ).toBeNull();
    expect(screen.queryByText(/^Plus /)).toBeNull();
    fakeGift = null;
  });

  it('keeps the upgrade badge for a free account whose gift is spent or closed', async () => {
    fakeLocals = { patreon: false, subscriber: false };
    fakeGift = {
      state: 'claimed',
      credits: 0,
      expiresAt: '2026-11-27T12:00:00.000Z',
      feedbackDue: false,
    };
    renderPage();

    expect(
      await screen.findByRole('link', {
        name: /upgrade to write cards with ai/i,
      })
    ).toBeInTheDocument();
    fakeGift = null;
  });

  it('keeps the upgrade badge for a free account', async () => {
    fakeLocals = { patreon: false, subscriber: false };
    renderPage();

    expect(
      await screen.findByRole('link', {
        name: /upgrade to write cards with ai/i,
      })
    ).toBeInTheDocument();
    expect(
      screen.queryByText('AI is on for PDF and PowerPoint')
    ).not.toBeInTheDocument();
  });

  it('does not record a choice for a signed-out visitor picking in the free preview', () => {
    fakeUser = null;
    fakeLocals = undefined;
    fakeFeatures = {};
    renderPage();
    fireEvent.click(screen.getByLabelText('Let AI write the cards'));

    expect(globalThis.localStorage.getItem('claude-ai-flashcards')).toBe(
      'true'
    );
    expect(globalThis.localStorage.getItem('ai-choice-at')).toBeNull();
  });
});

describe('UploadPage AI badge settings link', () => {
  beforeEach(() => {
    trackMock.mockClear();
    fakeUser = null;
    fakeLocals = undefined;
    globalThis.localStorage.clear();
    globalThis.sessionStorage.clear();
  });

  afterEach(() => {
    fakeUser = null;
    fakeLocals = undefined;
    globalThis.localStorage.clear();
  });

  it('shows a Manage in Settings link in the off state pointing at card-options without the pdf-ai anchor', () => {
    fakeUser = { id: 42 };
    fakeLocals = { patreon: true, subscriber: false };
    renderPage();
    const settings = screen.getByRole('link', { name: /manage in settings/i });
    expect(settings).toHaveAttribute('href', '/card-options?returnTo=/upload');
  });

  it('shows both the upgrade link and a Manage in Settings link in the free state', async () => {
    fakeUser = { id: 42 };
    fakeLocals = { patreon: false, subscriber: false };
    renderPage();
    expect(
      await screen.findByRole('link', {
        name: /upgrade to write cards with ai/i,
      })
    ).toHaveAttribute('href', '/pricing/');
    expect(
      screen.getByRole('link', { name: /manage in settings/i })
    ).toHaveAttribute('href', '/card-options?returnTo=/upload');
  });

  it('keeps the on state Manage in Settings link anchored at pdf-ai', () => {
    fakeUser = { id: 42 };
    fakeLocals = { patreon: true, subscriber: false };
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    renderPage();
    expect(
      screen.getByRole('link', { name: /manage in settings/i })
    ).toHaveAttribute('href', '/card-options?returnTo=/upload#pdf-ai');
  });

  it('tells the user the AI cards are steerable in the on state body', () => {
    fakeUser = { id: 42 };
    fakeLocals = { patreon: true, subscriber: false };
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    renderPage();
    expect(screen.getByText(/tell it what to focus on/i)).toBeInTheDocument();
  });

  it('shows AI off, as it is sent, when a signed-in session comes without the company AI was turned on for', () => {
    fakeUser = { id: 42 };
    fakeLocals = { patreon: true, subscriber: false };
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    globalThis.localStorage.setItem('claude-ai-flashcards-provider', 'openai');
    renderPage();
    expect(
      screen.queryByText(/tell it what to focus on/i)
    ).not.toBeInTheDocument();
  });

  it('tracks a click on the on state Manage in Settings link', () => {
    fakeUser = { id: 42 };
    fakeLocals = { patreon: true, subscriber: false };
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    renderPage();
    screen.getByRole('link', { name: /manage in settings/i }).click();
    expect(trackMock).toHaveBeenCalledWith('upload_ai_settings_link_clicked');
  });

  it('does not add a settings link in the anon state', () => {
    fakeUser = null;
    renderPage();
    expect(
      screen.queryByRole('link', { name: /manage in settings/i })
    ).not.toBeInTheDocument();
  });
});

describe('UploadPage AI off badge for a paying account', () => {
  const creditsRequests = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls.filter(([url]) => url === '/api/ai/credits');

  function stubCredits(
    credits: number,
    resets: 'pass' | 'period' = 'pass'
  ): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        url === '/api/ai/credits'
          ? new Response(
              JSON.stringify({
                credits,
                used: 1500 - credits,
                allowance: 1500,
                usable: true,
                windowEnd: null,
                resets,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          : new Response(null, { status: 204 })
      )
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  beforeEach(() => {
    fakeUser = { id: 42 };
    fakeLocals = undefined;
    fakeFeatures = undefined;
    globalThis.localStorage.clear();
    globalThis.sessionStorage.clear();
  });

  afterEach(() => {
    fakeUser = null;
    fakeLocals = undefined;
    fakeFeatures = undefined;
    globalThis.localStorage.clear();
    vi.unstubAllGlobals();
  });

  it.each([
    ['a Stripe subscriber', { subscriber: true, planSource: 'stripe' }],
    [
      'a 120-day pass holder',
      { subscriber: true, passKind: '120d', planSource: null },
    ],
    ['a lifetime account', { patreon: true, subscriber: false }],
    [
      'an Apple Pro account',
      { subscriber: true, passKind: 'unlimited', planSource: 'apple' },
    ],
  ])(
    'tells %s that AI cards are included and shows the credits left',
    async (_population, locals) => {
      fakeLocals = locals;
      globalThis.localStorage.setItem('claude-ai-flashcards', 'false');
      stubCredits(1347);
      renderPage();

      expect(
        screen.getByText('AI cards are included in your plan.')
      ).toBeInTheDocument();
      expect(
        await screen.findByText('1347 AI credits left.')
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Turn on AI cards' })
      ).toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: 'Manage in Settings' })
      ).toHaveAttribute('href', '/card-options?returnTo=/upload');
    }
  );

  describe('with free AI credits from the gift', () => {
    const EXPIRES = '2026-11-26T19:15:00.000Z';

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-24T19:15:00.000Z'));
      fakeGift = {
        state: 'claimed',
        credits: 100,
        expiresAt: EXPIRES,
        feedbackDue: false,
      };
    });

    afterEach(() => {
      vi.useRealTimers();
      fakeGift = null;
    });

    it('adds the gift under the plan credits for a paying account', async () => {
      fakeLocals = { patreon: true, subscriber: false };
      globalThis.localStorage.setItem('claude-ai-flashcards', 'false');
      stubCredits(300);
      renderPage();

      expect(
        await screen.findByText('300 AI credits left.')
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          `Plus 100 free AI credits until ${formatGiftDate(EXPIRES, 'en')}.`
        )
      ).toBeInTheDocument();
    });

    it('keeps the one gift line for a free account that also holds a credit pack', async () => {
      fakeLocals = { patreon: false, subscriber: false };
      fakeGift = {
        state: 'claimed',
        credits: 100,
        hasCredits: true,
        expiresAt: EXPIRES,
        firstUsed: false,
        validDays: 7,
        endsAt: '2026-12-04T22:00:00.000Z',
        feedbackDue: false,
        nextUploadUsesCredits: true,
        switchOnByDefault: true,
      };
      globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
      stubCredits(300);
      renderPage();

      expect(
        await screen.findByText('Holiday special: 100 free credits left')
      ).toBeInTheDocument();
      expect(screen.queryByText(/^Plus /)).not.toBeInTheDocument();
    });
  });

  it.each([
    {
      resets: 'pass' as const,
      line: '0 AI credits left. Your next deck builds without AI.',
    },
    {
      resets: 'period' as const,
      line: '0 AI credits left. Your next deck builds without AI until your credits reset.',
    },
  ])(
    'keeps the plan line and says what the next deck does with no credits left that reset by $resets',
    async ({ resets, line }) => {
      fakeLocals = { subscriber: true };
      stubCredits(0, resets);
      renderPage();

      expect(
        screen.getByText('AI cards are included in your plan.')
      ).toBeInTheDocument();
      expect(await screen.findByText(line)).toBeInTheDocument();
    }
  );

  it('runs the plan line into the next words in Japanese, with no space after 。', async () => {
    await i18n.changeLanguage('ja');
    try {
      fakeLocals = { subscriber: true };
      globalThis.localStorage.setItem('claude-ai-flashcards', 'false');
      stubCredits(1347);
      renderPage();

      const sentence = screen.getByText(
        'AI カードはご利用のプランに含まれています。'
      );
      expect(sentence.textContent).toBe(
        'AI カードはご利用のプランに含まれています。'
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('tells an account on the PDF default with no credits left that its next deck builds without AI', async () => {
    fakeLocals = { subscriber: true };
    fakeClaudeCardsByDefault = true;
    try {
      stubCredits(0);
      renderPage();

      expect(
        await screen.findByText(
          '0 AI credits left. Your next deck builds without AI.'
        )
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /turn ai off/i })
      ).toHaveTextContent('AI is on for PDF and PowerPoint');
    } finally {
      fakeClaudeCardsByDefault = undefined;
    }
  });

  it('keeps Turn on AI cards when the plan is spent but gift credits remain', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-24T19:15:00.000Z'));
    fakeLocals = { subscriber: true };
    fakeGift = {
      state: 'claimed',
      credits: 60,
      expiresAt: '2026-11-26T19:15:00.000Z',
      feedbackDue: false,
    };
    globalThis.localStorage.setItem('claude-ai-flashcards', 'false');
    try {
      stubCredits(0);
      renderPage();

      expect(
        await screen.findByRole('button', { name: 'Turn on AI cards' })
      ).toBeInTheDocument();
      expect(screen.queryByText(/builds without AI/)).toBeNull();
    } finally {
      fakeGift = null;
      vi.useRealTimers();
    }
  });

  it('leaves out Turn on AI cards once the plan has no AI credits left', async () => {
    fakeLocals = { subscriber: true };
    globalThis.localStorage.setItem('claude-ai-flashcards', 'false');
    stubCredits(0);
    renderPage();

    expect(
      await screen.findByText(
        '0 AI credits left. Your next deck builds without AI.'
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Turn on AI cards' })
    ).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Manage in Settings' })
    ).toBeInTheDocument();
  });

  it.each([
    {
      state: 'on',
      label: 'AI はオン',
      user: { id: 42 },
      locals: { subscriber: true },
      ai: 'true',
    },
    {
      state: 'off',
      label: 'AI はオフ',
      user: { id: 42 },
      locals: { subscriber: true },
      ai: 'false',
    },
    {
      state: 'free',
      label: 'AI はオフ',
      user: { id: 42 },
      locals: { patreon: false, subscriber: false },
      ai: 'false',
    },
    {
      state: 'signed-out',
      label: 'AI がカードを作成できます：',
      user: null,
      locals: undefined,
      ai: 'false',
    },
  ])(
    'ends each Japanese sentence in the $state badge with 。 and no space after it',
    async ({ label, user, locals, ai }) => {
      await i18n.changeLanguage('ja');
      try {
        fakeUser = user;
        fakeLocals = locals;
        globalThis.localStorage.setItem('claude-ai-flashcards', ai);
        stubCredits(1347);
        renderPage();

        const badge = screen
          .getByText(label)
          .closest('[role="status"]') as HTMLElement;
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(badge.textContent).not.toMatch(/\.|。 /);
      } finally {
        await i18n.changeLanguage('en');
      }
    }
  );

  it.each([
    {
      state: 'on',
      label: 'AI 已开启',
      user: { id: 42 },
      locals: { subscriber: true },
      ai: 'true',
    },
    {
      state: 'off',
      label: 'AI 已关闭',
      user: { id: 42 },
      locals: { subscriber: true },
      ai: 'false',
    },
    {
      state: 'signed-out',
      label: 'AI 可以为你编写卡片：',
      user: null,
      locals: undefined,
      ai: 'false',
    },
  ])(
    'ends each Simplified Chinese sentence in the $state badge with 。 and no space after it',
    async ({ label, user, locals, ai }) => {
      await i18n.changeLanguage('zh');
      try {
        fakeUser = user;
        fakeLocals = locals;
        globalThis.localStorage.setItem('claude-ai-flashcards', ai);
        stubCredits(1347);
        renderPage();

        const badge = screen
          .getByText(label)
          .closest('[role="status"]') as HTMLElement;
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(badge.textContent).toMatch(/。/);
        expect(badge.textContent).not.toMatch(/\.|。 /);
      } finally {
        await i18n.changeLanguage('en');
      }
    }
  );

  it('keeps the on badge copy, with the credits left, for a paying account with AI on', async () => {
    fakeLocals = { subscriber: true };
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    stubCredits(1347);
    renderPage();

    await screen.findByText('1347 AI credits left.');
    const badge = screen
      .getByText('AI is on')
      .closest('[role="status"]') as HTMLElement;
    expect(badge.textContent).toBe(
      'AI is on AI writes your cards. Tell it what to focus on: high-yield topics, more multiple choice, one cloze per list. Manage in Settings.1347 AI credits left.'
    );
  });

  it('reads the credits once for the paying off state', async () => {
    fakeLocals = { subscriber: true };
    const fetchMock = stubCredits(1347);
    renderPage();

    await screen.findByText('1347 AI credits left.');
    expect(creditsRequests(fetchMock)).toHaveLength(1);
  });

  it('reads the credits once for a signed-in free account and keeps the upgrade badge when no bought credits pay', async () => {
    fakeLocals = { patreon: false, subscriber: false };
    const fetchMock = stubCredits(1347);
    renderPage();

    await waitFor(() => expect(creditsRequests(fetchMock)).toHaveLength(1));
    expect(
      await screen.findByRole('link', {
        name: /upgrade to write cards with ai/i,
      })
    ).toBeInTheDocument();
    expect(
      screen.queryByText('AI cards are included in your plan.')
    ).toBeNull();
  });

  it.each([
    {
      population: 'a signed-out visitor',
      user: null,
      locals: undefined,
      features: undefined,
      badge: () => screen.getByRole('link', { name: /sign in to turn on AI/i }),
    },
    {
      population: 'a signed-out visitor with the AI choice',
      user: null,
      locals: undefined,
      features: {},
      badge: () => screen.getByLabelText('Let AI write the cards'),
    },
  ])(
    'does not claim a plan or read credits for $population',
    async ({ user, locals, features, badge }) => {
      fakeUser = user;
      fakeLocals = locals;
      fakeFeatures = features;
      const fetchMock = stubCredits(1347);
      renderPage();

      expect(badge()).toBeInTheDocument();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(
        screen.queryByText('AI cards are included in your plan.')
      ).toBeNull();
      expect(creditsRequests(fetchMock)).toHaveLength(0);
    }
  );
});

const SIGNUP_FLAG_KEY = 'signup_completed_tracked';

const callsFor = (name: string) =>
  trackMock.mock.calls.filter(([eventName]) => eventName === name);

const onboardedCalls = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.filter(([url]) => url === '/api/users/me/onboarded');

describe('UploadPage analytics', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    trackMock.mockClear();
    fakeUser = null;
    globalThis.sessionStorage.clear();
    fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    fakeUser = null;
    globalThis.sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it('tracks upload_page_viewed once on mount', () => {
    renderPage();
    expect(callsFor('upload_page_viewed')).toHaveLength(1);
  });

  it('does not also fire a separate AI badge impression on every page view', () => {
    renderPage();
    expect(callsFor('upload_ai_badge_viewed')).toHaveLength(0);
  });

  it('tracks signup_completed for a brand-new account that just signed up', () => {
    fakeUser = {
      id: 42,
      created_at: new Date().toISOString(),
      onboarded_at: null,
    };
    renderPage();
    expect(callsFor('signup_completed')).toHaveLength(1);
  });

  it('tags an OAuth sign-up started from the upload card with its origin, once', () => {
    globalThis.sessionStorage.setItem(
      '2anki-ai-gift-signup-origin',
      'upload_card_ai'
    );
    fakeUser = {
      id: 42,
      created_at: new Date().toISOString(),
      onboarded_at: null,
    };
    renderPage();
    expect(callsFor('signup_completed')).toEqual([
      [
        'signup_completed',
        { method: 'oauth', signup_origin: 'upload_card_ai' },
      ],
    ]);
    expect(
      globalThis.sessionStorage.getItem('2anki-ai-gift-signup-origin')
    ).toBeNull();
  });

  it('forgets the card origin when the person signs in to an existing account instead', () => {
    globalThis.sessionStorage.setItem(
      '2anki-ai-gift-signup-origin',
      'upload_card_ai'
    );
    fakeUser = {
      id: 42,
      created_at: '2020-01-01T00:00:00.000Z',
      onboarded_at: '2020-01-01T00:00:00.000Z',
    };
    renderPage();
    expect(
      globalThis.sessionStorage.getItem('2anki-ai-gift-signup-origin')
    ).toBeNull();
  });

  it('records an ordinary OAuth sign-up with no origin, as before', () => {
    fakeUser = {
      id: 42,
      created_at: new Date().toISOString(),
      onboarded_at: null,
    };
    renderPage();
    expect(callsFor('signup_completed')).toEqual([
      ['signup_completed', { method: 'oauth' }],
    ]);
  });

  it('does not track signup_completed for an already-onboarded user', () => {
    fakeUser = {
      id: 42,
      created_at: new Date().toISOString(),
      onboarded_at: new Date().toISOString(),
    };
    renderPage();
    expect(callsFor('signup_completed')).toHaveLength(0);
  });

  it('does not track signup_completed for an account created long ago', () => {
    fakeUser = {
      id: 42,
      created_at: '2024-01-01T00:00:00.000Z',
      onboarded_at: null,
    };
    renderPage();
    expect(callsFor('signup_completed')).toHaveLength(0);
  });

  it('does not double-fire signup_completed when the email path already tracked it', () => {
    globalThis.sessionStorage.setItem(SIGNUP_FLAG_KEY, '1');
    fakeUser = {
      id: 42,
      created_at: new Date().toISOString(),
      onboarded_at: null,
    };
    renderPage();
    expect(callsFor('signup_completed')).toHaveLength(0);
  });

  it('does not track signup_completed when there is no signed-in user', () => {
    fakeUser = null;
    renderPage();
    expect(callsFor('signup_completed')).toHaveLength(0);
  });

  it('marks a brand-new account onboarded so a later session cannot re-count the signup', () => {
    fakeUser = {
      id: 42,
      created_at: new Date().toISOString(),
      onboarded_at: null,
    };
    renderPage();
    expect(onboardedCalls(fetchMock)).toEqual([
      ['/api/users/me/onboarded', { method: 'PATCH', credentials: 'include' }],
    ]);
  });

  it('marks the account onboarded even when the email path already tracked the signup', () => {
    globalThis.sessionStorage.setItem(SIGNUP_FLAG_KEY, '1');
    fakeUser = {
      id: 42,
      created_at: new Date().toISOString(),
      onboarded_at: null,
    };
    renderPage();
    expect(onboardedCalls(fetchMock)).toHaveLength(1);
  });

  it('does not mark an already-onboarded account again', () => {
    fakeUser = {
      id: 42,
      created_at: new Date().toISOString(),
      onboarded_at: new Date().toISOString(),
    };
    renderPage();
    expect(onboardedCalls(fetchMock)).toHaveLength(0);
  });
});

const collectUnwrappedTextNodes = (root: HTMLElement): string[] => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const offenders: string[] = [];
  let node = walker.nextNode();
  while (node != null) {
    const hasVisibleText = (node.textContent ?? '').trim().length > 0;
    const parentMixesElements =
      (node.parentElement?.childElementCount ?? 0) > 0;
    const parentIsBadgeContainer =
      node.parentElement?.className.includes('aiOffBadgeBody') ?? false;
    if (hasVisibleText && (parentMixesElements || parentIsBadgeContainer)) {
      offenders.push(node.textContent ?? '');
    }
    node = walker.nextNode();
  }
  return offenders;
};

describe('UploadPage for an account with no plan whose bought credits pay for uploads', () => {
  function stubBoughtCredits(
    state: 'ready' | 'converting' | 'tooFew' | null,
    credits = 250
  ) {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          url === '/api/ai/credits'
            ? new Response(
                JSON.stringify({
                  credits,
                  used: 250 - credits,
                  allowance: 0,
                  usable: false,
                  boughtCreditsPayUploads: state === 'ready',
                  boughtCredits: state,
                  windowEnd: '2027-02-18T00:00:00.000Z',
                  resets: 'pass',
                }),
                {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }
              )
            : new Response(null, { status: 204 })
        )
      )
    );
  }

  beforeEach(() => {
    fakeUser = { id: 42 };
    fakeLocals = { patreon: false, subscriber: false };
    fakeFeatures = undefined;
    fakeGift = null;
    globalThis.localStorage.clear();
    globalThis.sessionStorage.clear();
  });

  afterEach(() => {
    fakeUser = null;
    fakeLocals = undefined;
    globalThis.localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('offers Claude with the credits left and no upgrade badge', async () => {
    stubBoughtCredits('ready');
    renderPage();

    expect(
      await screen.findByText('Your AI credits pay for AI cards.')
    ).toBeInTheDocument();
    expect(screen.getByText('250 AI credits left.')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Turn on AI cards' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', {
        name: /upgrade to write cards with ai/i,
      })
    ).toBeNull();
  });

  it('turns Claude on for the upload from the badge', async () => {
    stubBoughtCredits('ready');
    renderPage();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Turn on AI cards' })
    );

    expect(await screen.findByText('AI is on')).toBeInTheDocument();
    expect(screen.getByTestId('upload-form-stub')).toHaveAttribute(
      'data-ai-on',
      'true'
    );
    expect(globalThis.localStorage.getItem('claude-ai-flashcards')).toBe(
      'true'
    );
  });

  it('keeps offering Claude while the account converts another upload', async () => {
    stubBoughtCredits('converting');
    renderPage();

    expect(
      await screen.findByText('Your AI credits pay for AI cards.')
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', {
        name: /upgrade to write cards with ai/i,
      })
    ).toBeNull();
  });

  it('says credits under one hold are too few for an upload and offers a top-up, not an upgrade', async () => {
    stubBoughtCredits('tooFew', 30);
    renderPage();

    expect(
      await screen.findByText(
        '30 AI credits left. That is too few for an upload with AI.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Top up — $5' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', {
        name: /upgrade to write cards with ai/i,
      })
    ).toBeNull();
  });

  it('shows no upgrade prompt while the credits are still loading', async () => {
    let answer!: (response: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url === '/api/ai/credits'
          ? new Promise<Response>((resolve) => (answer = resolve))
          : Promise.resolve(new Response(null, { status: 204 }))
      )
    );
    renderPage();

    expect(
      screen.queryByRole('link', {
        name: /upgrade to write cards with ai/i,
      })
    ).toBeNull();
    answer(
      new Response(
        JSON.stringify({
          credits: 250,
          used: 0,
          allowance: 0,
          usable: false,
          boughtCreditsPayUploads: true,
          boughtCredits: 'ready',
          windowEnd: '2027-02-18T00:00:00.000Z',
          resets: 'pass',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    expect(
      await screen.findByText('Your AI credits pay for AI cards.')
    ).toBeInTheDocument();
  });

  it('keeps the upgrade badge once the server says no bought credits are left', async () => {
    stubBoughtCredits(null);
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    renderPage();

    expect(
      await screen.findByRole('link', {
        name: /upgrade to write cards with ai/i,
      })
    ).toBeInTheDocument();
    expect(screen.getByTestId('upload-form-stub')).toHaveAttribute(
      'data-ai-on',
      'false'
    );
  });
});

describe('UploadPage AI badge survives browser translation', () => {
  beforeEach(() => {
    fakeUser = null;
    fakeLocals = undefined;
    globalThis.localStorage.clear();
    globalThis.sessionStorage.clear();
  });

  afterEach(() => {
    fakeUser = null;
    fakeLocals = undefined;
    globalThis.localStorage.clear();
  });

  const badgeFor = (label: RegExp): HTMLElement => {
    const badgeLabel = screen.getByText(label);
    return badgeLabel.closest('[role="status"]') as HTMLElement;
  };

  it('renders no bare text nodes in the anon branch', () => {
    renderPage();
    expect(
      collectUnwrappedTextNodes(badgeFor(/AI can write your cards/))
    ).toEqual([]);
  });

  it('renders no bare text nodes in the free branch', () => {
    fakeUser = { id: 42 };
    fakeLocals = { patreon: false, subscriber: false };
    renderPage();
    expect(collectUnwrappedTextNodes(badgeFor(/AI is off/))).toEqual([]);
  });

  it('renders no bare text nodes in the on branch', () => {
    fakeUser = { id: 42 };
    fakeLocals = { patreon: true, subscriber: false };
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    renderPage();
    expect(collectUnwrappedTextNodes(badgeFor(/AI is on/))).toEqual([]);
  });

  it('renders no bare text nodes in the off branch', () => {
    fakeUser = { id: 42 };
    fakeLocals = { patreon: true, subscriber: false };
    renderPage();
    expect(collectUnwrappedTextNodes(badgeFor(/AI is off/))).toEqual([]);
  });
});

describe('UploadPage checkout return', () => {
  beforeEach(() => {
    reportPurchaseConversion.mockReset();
    replayPendingPurchaseConversions.mockReset();
    storePassToken.mockReset();
    fakeLocalsLoading = false;
    fakeUser = null;
    fakeLocals = undefined;
    fakeFeatures = undefined;
  });

  it('replays any purchase held across a reload once locals resolve', () => {
    fakeUser = { id: 42, email: 'buyer@example.com' };

    renderPage('/upload');

    expect(replayPendingPurchaseConversions).toHaveBeenCalledTimes(1);
    expect(replayPendingPurchaseConversions).toHaveBeenCalledWith({
      id: 42,
      email: 'buyer@example.com',
    });
  });

  it('does not replay held purchases while user locals load', () => {
    fakeLocalsLoading = true;

    renderPage('/upload');

    expect(replayPendingPurchaseConversions).not.toHaveBeenCalled();
  });

  afterEach(() => {
    fakeLocalsLoading = false;
    fakeUser = null;
    fakeFeatures = undefined;
  });

  it('refreshes the AI credits and the gift balance on return from a credits purchase', async () => {
    fakeUser = { id: 42 };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    render(buildPage('/upload?credits=added&session_id=cs_1', queryClient));

    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['aiGift'] })
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['aiCredits'] });
  });

  it('confirms added credits in a plain hairline notice under the header', async () => {
    fakeUser = { id: 42 };

    renderPage('/upload?credits=added&session_id=cs_1');

    const notice = await screen.findByText(
      /^250 credits added\. Valid through /
    );
    const box = notice.closest('[role="status"]');
    expect(box).toHaveClass(pageStyles.notice);
    expect(box).toHaveAttribute('aria-live', 'polite');
    expect(
      screen
        .getByRole('heading', { level: 1 })
        .compareDocumentPosition(box as Element) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('keeps the checkout params in the URL and reports nothing while user locals load', () => {
    fakeLocalsLoading = true;

    renderPage('/upload?from=pass&session_id=cs_test_abc123');

    expect(screen.getByTestId('location-search')).toHaveTextContent(
      'session_id=cs_test_abc123'
    );
    expect(reportPurchaseConversion).not.toHaveBeenCalled();
  });

  it('reports the purchase with the signed-in email once locals resolve, then strips the params', async () => {
    fakeUser = { id: 42, email: 'buyer@example.com' };

    renderPage('/upload?from=pass&session_id=cs_test_abc123');

    await waitFor(() =>
      expect(reportPurchaseConversion).toHaveBeenCalledWith('cs_test_abc123', {
        id: 42,
        email: 'buyer@example.com',
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId('location-search')).not.toHaveTextContent(
        'session_id'
      )
    );
  });

  it('reports an anonymous pass return without an email and stores the pass', async () => {
    renderPage('/upload?pass_session=cs_test_anon456');

    await waitFor(() =>
      expect(reportPurchaseConversion).toHaveBeenCalledWith(
        'cs_test_anon456',
        null
      )
    );
    expect(storePassToken).toHaveBeenCalledWith('cs_test_anon456');
  });

  it('confirms the active Day Pass and the next step', async () => {
    fakeFeatures = {};

    renderPage('/upload?pass_session=cs_test_flag_on');

    await waitFor(() =>
      expect(
        screen.getByText(
          'Once the payment goes through, drop your file again to start your Day Pass and get every card.'
        )
      ).toBeInTheDocument()
    );
    expect(storePassToken).toHaveBeenCalledWith('cs_test_flag_on');
  });

  it('drops the drop-again confirmation once the page starts delivering the deck with the pass', async () => {
    fakeFeatures = {};
    const confirmation =
      'Once the payment goes through, drop your file again to start your Day Pass and get every card.';

    renderPage('/upload?pass_session=cs_test_held');
    await waitFor(() =>
      expect(screen.getByText(confirmation)).toBeInTheDocument()
    );
    act(() => startPassDeck?.());

    expect(screen.queryByText(confirmation)).toBeNull();
  });

  it('stores an anonymous pass before user locals resolve, and strips it after', async () => {
    fakeLocalsLoading = true;

    const { rerenderPage } = renderPage('/upload?pass_session=cs_test_slow');

    expect(storePassToken).toHaveBeenCalledWith('cs_test_slow');
    expect(screen.getByTestId('location-search')).toHaveTextContent(
      'pass_session=cs_test_slow'
    );

    fakeLocalsLoading = false;
    rerenderPage();

    await waitFor(() =>
      expect(screen.getByTestId('location-search')).not.toHaveTextContent(
        'pass_session'
      )
    );
    expect(reportPurchaseConversion).toHaveBeenCalledWith('cs_test_slow', null);
  });

  it('reports a signed-in return once locals resolve after a loading first render', async () => {
    fakeLocalsLoading = true;

    const { rerenderPage } = renderPage(
      '/upload?checkout=success&session_id=cs_test_pro'
    );
    expect(reportPurchaseConversion).not.toHaveBeenCalled();

    fakeLocalsLoading = false;
    fakeUser = { id: 7, email: 'pro@example.com' };
    rerenderPage();

    await waitFor(() =>
      expect(reportPurchaseConversion).toHaveBeenCalledWith('cs_test_pro', {
        id: 7,
        email: 'pro@example.com',
      })
    );
  });

  it('ignores a bare session_id that did not come back from checkout', () => {
    renderPage('/upload?session_id=cs_test_planted');

    expect(reportPurchaseConversion).not.toHaveBeenCalled();
  });
});

describe('UploadPage after the Day Pass credit offer was retired', () => {
  const originalFetch = globalThis.fetch;
  let creditRequests = 0;

  beforeEach(() => {
    creditRequests = 0;
    trackMock.mockReset();
    globalThis.fetch = vi.fn(async (url: string) => {
      if (String(url).includes('day-pass-credit')) {
        creditRequests += 1;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          eligible: true,
          display: '$23',
          semesterDisplay: '$29',
          dayPassDisplay: '$6',
          endsAt: '2026-11-14T10:00:00.000Z',
        }),
      };
    }) as unknown as typeof fetch;
    fakeUser = { id: 42, email: 'buyer@example.com' };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    fakeUser = null;
    fakeLocals = undefined;
    fakeFeatures = undefined;
  });

  it.each([
    [
      'a Day Pass holder back from checkout',
      '/upload?from=pass&session_id=cs_test_day',
      {},
    ],
    [
      'a past-due subscriber who still holds a Day Pass',
      '/upload',
      { subscriptionInfo: { email: 'payer@example.com' } },
    ],
  ])('never asks for the offer for %s', async (_who, path, extraLocals) => {
    fakeLocals = {
      subscriber: true,
      passKind: '24h',
      planSource: null,
      ...extraLocals,
    };

    renderPage(path);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(creditRequests).toBe(0);
    expect(screen.queryByText(/Move up to the Semester Pass/)).toBeNull();
    expect(trackMock).not.toHaveBeenCalledWith(
      'day_pass_credit_offer_shown',
      expect.anything()
    );
  });
});

describe('UploadPage signed-out Claude checkbox', () => {
  const CLAUDE_BOX = 'Let AI write the cards';
  const SAMPLE_LINE =
    'For notes without headings or toggles. See a free sample first.';
  const GIFT_OPEN: AiGiftStatus = {
    state: 'open',
    credits: 100,
    hasCredits: false,
    validDays: 7,
    endsAt: '2027-01-02T12:00:00.000Z',
    claimsCloseAt: '2026-12-31T12:00:00.000Z',
    feedbackDue: false,
  };

  const box = () => screen.getByRole('checkbox', { name: CLAUDE_BOX });
  const form = () => screen.getByTestId('upload-form-stub');
  const eventCalls = (name: string) =>
    trackMock.mock.calls.filter(([event]) => event === name);

  beforeEach(() => {
    trackMock.mockClear();
    fakeUser = null;
    fakeLocals = undefined;
    fakeFeatures = {};
    fakeGift = null;
    fakePassToken = null;
    globalThis.localStorage.clear();
    globalThis.sessionStorage.clear();
  });

  afterEach(() => {
    fakeFeatures = undefined;
    fakeGift = null;
    fakePassToken = null;
    globalThis.localStorage.clear();
  });

  describe('while the gift is open', () => {
    beforeEach(() => {
      fakeGift = GIFT_OPEN;
    });

    it('leads with the ordinary dropzone and one unticked checkbox: no radios, no mode switch, no Free pill', () => {
      renderPage();

      expect(box()).not.toBeChecked();
      expect(screen.queryAllByRole('radio')).toEqual([]);
      expect(screen.queryByRole('button', { name: 'As written' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'With AI' })).toBeNull();
      expect(screen.queryByText('Free')).toBeNull();
      expect(screen.queryByText(/Free account needed/)).toBeNull();
      expect(form()).toBeVisible();
      expect(screen.queryByTestId('ai-notes-dropzone')).toBeNull();
    });

    it('puts the checkbox after the dropzone, so focus reaches the dropzone first', () => {
      renderPage();

      expect(
        form().compareDocumentPosition(box()) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });

    it('says how many credits an account gets and until when, from the day new grants stop', () => {
      renderPage();

      expect(
        screen.getByText(
          'For notes without headings or toggles. Holiday special until 31 December, free with an account: 100 credits, one gift per account.'
        )
      ).toBeInTheDocument();
      expect(screen.queryByText(SAMPLE_LINE)).toBeNull();
    });

    it('reads the day new grants stop from the server, not a fixed day', () => {
      fakeGift = {
        ...GIFT_OPEN,
        credits: 1,
        claimsCloseAt: '2027-01-15T12:00:00.000Z',
      };
      renderPage();

      expect(
        screen.getByText(
          'For notes without headings or toggles. Holiday special until 15 January, free with an account: 1 credit, one gift per account.'
        )
      ).toBeInTheDocument();
    });

    it('swaps in the gift dropzone and the consent line when ticked, and records the AI mode once', () => {
      renderPage();

      fireEvent.click(box());
      expect(screen.getByTestId('ai-notes-dropzone')).toBeInTheDocument();
      expect(form()).not.toBeVisible();
      expect(
        screen.getByText(
          /Your file goes to Anthropic's API to write the cards\./
        )
      ).toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: 'Privacy policy' })
      ).toHaveAttribute('href', '/documentation/reference/privacy');

      fireEvent.click(box());
      fireEvent.click(box());

      expect(eventCalls('ai_mode_selected')).toEqual([
        ['ai_mode_selected', { surface: 'upload_card', signed_in: false }],
      ]);
    });

    it('restores the ordinary dropzone and hides the consent line when unticked', () => {
      renderPage();

      fireEvent.click(box());
      fireEvent.click(box());

      expect(screen.queryByTestId('ai-notes-dropzone')).toBeNull();
      expect(form()).toBeVisible();
      expect(form()).toHaveAttribute('data-ai-on', 'false');
      expect(screen.queryByText(/goes to Anthropic's API/)).toBeNull();
    });

    it('fires the same on and off events the radios fired', () => {
      renderPage();

      fireEvent.click(box());
      fireEvent.click(box());

      expect(
        trackMock.mock.calls.filter(([event]) =>
          String(event).startsWith('upload_ai_turned_')
        )
      ).toEqual([
        ['upload_ai_turned_on', { surface: 'upload' }],
        ['upload_ai_turned_off', { surface: 'upload' }],
      ]);
    });

    it('ticks the box for a returning visitor who chose Claude, showing the gift dropzone without recording a new choice', () => {
      globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
      renderPage();

      expect(box()).toBeChecked();
      expect(screen.getByTestId('ai-notes-dropzone')).toBeInTheDocument();
      expect(eventCalls('ai_mode_selected')).toEqual([]);
    });

    it('describes the checkbox with its line, and with the consent line once ticked', () => {
      renderPage();

      const describedBy = () =>
        (box().getAttribute('aria-describedby') ?? '')
          .split(' ')
          .map((id) => document.getElementById(id)?.textContent);
      expect(describedBy()).toEqual([
        'For notes without headings or toggles. Holiday special until 31 December, free with an account: 100 credits, one gift per account.',
      ]);

      fireEvent.click(box());

      expect(describedBy()).toEqual([
        'For notes without headings or toggles. Holiday special until 31 December, free with an account: 100 credits, one gift per account.',
        "Your file goes to Anthropic's API to write the cards. Privacy policy",
      ]);
      expect(
        screen
          .getByText(/goes to Anthropic's API/)
          .closest('[aria-live="polite"]')
      ).not.toBeNull();
    });
  });

  it.each<[string, AiGiftStatus]>([
    ['the gift is closed', { state: 'closed', feedbackDue: false }],
    [
      'the network is at its grant limit',
      { state: 'full', feedbackDue: false },
    ],
  ])(
    'shows the sample line and keeps the sample path when %s',
    (_case, status) => {
      fakeGift = status;
      renderPage();

      expect(screen.getByText(SAMPLE_LINE)).toBeInTheDocument();
      fireEvent.click(box());

      expect(form()).toBeVisible();
      expect(form()).toHaveAttribute('data-ai-on', 'true');
      expect(screen.queryByTestId('ai-notes-dropzone')).toBeNull();
      expect(eventCalls('ai_mode_selected')).toEqual([]);
    }
  );

  it('shows a signed-out pass holder the sample line and the form, not the gift', () => {
    fakeGift = GIFT_OPEN;
    fakePassToken = 'cs_pass';
    renderPage();

    expect(screen.getByText(SAMPLE_LINE)).toBeInTheDocument();
    fireEvent.click(box());

    expect(form()).toHaveAttribute('data-ai-on', 'true');
    expect(screen.queryByTestId('ai-notes-dropzone')).toBeNull();
  });

  it('keeps the line empty and says nothing of the gift while its status loads', () => {
    fakeGift = null;
    renderPage();

    const helpId = (box().getAttribute('aria-describedby') ?? '').split(' ')[0];
    expect(document.getElementById(helpId)).toHaveTextContent(/^$/);
    expect(screen.queryByText(/free with an account/i)).toBeNull();
    expect(screen.queryByText(SAMPLE_LINE)).toBeNull();

    fireEvent.click(box());
    expect(form()).toHaveAttribute('data-ai-on', 'true');
  });

  it('keeps the line empty while the session loads, even with the gift status known', () => {
    fakeFeatures = undefined;
    fakeLocalsLoading = true;
    fakeGift = GIFT_OPEN;
    try {
      renderPage();

      expect(box()).not.toBeChecked();
      expect(screen.queryByText(/free with an account/i)).toBeNull();
    } finally {
      fakeLocalsLoading = false;
    }
  });
});

describe('UploadPage gift switch for a signed-in free account', () => {
  afterEach(() => {
    fakeUser = null;
    fakeLocals = undefined;
    fakeGift = null;
  });

  it('names the two modes As written and With AI, with no Free pill and no Claude checkbox', async () => {
    fakeUser = { id: 42 };
    fakeLocals = { patreon: false, subscriber: false };
    fakeGift = {
      state: 'open',
      credits: 100,
      hasCredits: true,
      validDays: 7,
      endsAt: '2026-12-04T22:00:00.000Z',
      feedbackDue: false,
      nextUploadUsesCredits: true,
      switchOnByDefault: true,
    };
    renderPage();

    expect(
      await screen.findByRole('button', { name: 'As written' })
    ).toHaveTextContent(/^As written$/);
    expect(screen.getByRole('button', { name: 'With AI' })).toHaveTextContent(
      /^With AI$/
    );
    expect(screen.queryByText('Free')).toBeNull();
    expect(
      screen.queryByRole('checkbox', { name: 'Let AI write the cards' })
    ).toBeNull();
  });
});

describe('UploadPage gift card frame', () => {
  const GIFT_TERMS = {
    credits: 100,
    validDays: 7,
    endsAt: '2027-01-02T12:00:00.000Z',
    feedbackDue: false,
  };
  const SIGNED_IN = { id: 42 };

  afterEach(() => {
    fakeUser = null;
    fakeLocals = undefined;
    fakeFeatures = undefined;
    fakeGift = null;
    fakePassToken = null;
    fakeLocalsLoading = false;
  });

  it.each<
    [string, 'card' | 'passThrough', FakeUser, AiGiftStatus, string | null]
  >([
    [
      'signed out with the gift open',
      'card',
      null,
      { state: 'open', hasCredits: false, ...GIFT_TERMS },
      null,
    ],
    [
      'signed in with gift credits to claim',
      'card',
      SIGNED_IN,
      {
        state: 'open',
        hasCredits: true,
        nextUploadUsesCredits: true,
        switchOnByDefault: true,
        ...GIFT_TERMS,
      },
      null,
    ],
    [
      'signed in holding claimed gift credits',
      'card',
      SIGNED_IN,
      {
        state: 'claimed',
        hasCredits: true,
        expiresAt: '2027-01-09T12:00:00.000Z',
        firstUsed: false,
        ...GIFT_TERMS,
      },
      null,
    ],
    [
      'signed in with no gift credits',
      'passThrough',
      SIGNED_IN,
      { state: 'open', hasCredits: false, ...GIFT_TERMS },
      null,
    ],
    [
      'signed out with the gift closed',
      'passThrough',
      null,
      { state: 'closed', feedbackDue: false },
      null,
    ],
    [
      'signed out with the gift at its grant limit',
      'passThrough',
      null,
      { state: 'full', feedbackDue: false },
      null,
    ],
    [
      'a signed-out pass holder with the gift open',
      'passThrough',
      null,
      { state: 'open', hasCredits: false, ...GIFT_TERMS },
      'cs_pass',
    ],
  ])(
    'draws the gift card %s with the %s class, never the home panel one',
    async (_case, expected, user, gift, passToken) => {
      fakeUser = user;
      fakeLocals = { patreon: false, subscriber: false };
      fakeFeatures = {};
      fakeGift = gift;
      fakePassToken = passToken;
      renderPage();

      const card = await screen.findByTestId('upload-card');
      expect(card).toHaveClass(giftCardStyles[expected]);
      expect(card).not.toHaveClass(giftCardStyles.inPanel);
    }
  );

  it('draws no frame while the session is still loading', () => {
    fakeLocalsLoading = true;
    fakeGift = { state: 'open', hasCredits: false, ...GIFT_TERMS };
    renderPage();

    const card = screen.getByTestId('upload-card');
    expect(card).toHaveClass(giftCardStyles.passThrough);
    expect(card).not.toHaveClass(giftCardStyles.card);
  });
});

describe('UploadPage canonical', () => {
  withPrerenderedCanonical(canonicalUrl('/app'));

  it('owns one canonical, the upload URL, over a stale prerendered one', () => {
    renderPage();
    expect(canonicalHrefs()).toEqual(['https://2anki.net/upload/']);
  });
});

describe('UploadPage AI provider change', () => {
  const TWO: AiProvidersSession = {
    offered: ['anthropic', 'openai'],
    chosen: null,
  };
  const change = () => screen.queryByRole('button', { name: /^Change AI/ });
  const stubSave = (status: number) => {
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/users/ai-provider' && status === 200) {
        fakeAiProviders = { ...TWO, chosen: 'openai' };
      }
      return Promise.resolve(
        new Response(
          JSON.stringify(
            url === '/api/users/debug/locals'
              ? { aiProviders: fakeAiProviders }
              : { url, method: init?.method }
          ),
          {
            status: url === '/api/users/ai-provider' ? status : 200,
            headers: { 'Content-Type': 'application/json' },
          }
        )
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };
  const pickOpenAi = () => {
    fireEvent.click(change()!);
    fireEvent.click(screen.getByRole('radio', { name: /OpenAI/ }));
  };

  beforeEach(() => {
    globalThis.localStorage.clear();
    fakeUser = { id: 42 };
    fakeLocals = { patreon: true, subscriber: false };
    fakeAiProviders = TWO;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    globalThis.localStorage.clear();
    fakeUser = null;
    fakeLocals = undefined;
    fakeFeatures = undefined;
    fakeAiProviders = undefined;
    fakeClaudeCardsByDefault = undefined;
    fakeGift = null;
  });

  it.each([
    ['one provider is offered', { offered: ['anthropic'], chosen: null }],
    ['the session lists none', undefined],
  ])('shows no provider line when %s', (_label, session) => {
    fakeAiProviders = session;
    renderPage();
    expect(change()).toBeNull();
    expect(screen.queryByText(/Anthropic/)).toBeNull();
  });

  it('shows no provider line to a signed-out visitor who ticks the box', () => {
    fakeUser = null;
    fakeLocals = undefined;
    fakeFeatures = {};
    renderPage();
    fireEvent.click(screen.getByLabelText('Let AI write the cards'));
    expect(change()).toBeNull();
    expect(screen.getByText(/goes to Anthropic's API/)).toBeInTheDocument();
  });

  it('shows no provider line to a free account with no credits', () => {
    fakeLocals = { patreon: false, subscriber: false };
    renderPage();
    expect(change()).toBeNull();
  });

  it('names the new company at once and asks for AI again', async () => {
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    const fetchMock = stubSave(200);
    const { rerenderPage } = renderPage();
    expect(
      screen.getByText("Your file goes to Anthropic's API to write the cards.")
    ).toBeInTheDocument();

    pickOpenAi();
    await waitFor(() =>
      expect(screen.getByRole('radiogroup').textContent).toContain('OpenAI')
    );
    await waitFor(() =>
      expect(globalThis.localStorage.getItem('claude-ai-flashcards')).toBe(
        'false'
      )
    );
    rerenderPage();

    expect(screen.getByTestId('upload-form-stub')).toHaveAttribute(
      'data-ai-on',
      'false'
    );
    expect(screen.queryByText(/goes to Anthropic's API/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /turn ai on/i }));
    expect(
      screen.getByText("Your file goes to OpenAI's API to write the cards.")
    ).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([url]) => url === '/api/users/ai-provider')
    ).toHaveLength(1);
  });

  it('keeps the company and the AI choice when saving fails', async () => {
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    stubSave(500);
    renderPage();
    pickOpenAi();
    expect(
      await screen.findByText(/Couldn't save your choice/)
    ).toBeInTheDocument();
    expect(
      screen.getByText("Your file goes to Anthropic's API to write the cards.")
    ).toBeInTheDocument();
    expect(globalThis.localStorage.getItem('claude-ai-flashcards')).toBe(
      'true'
    );
  });

  it('does not say a file goes to the company when AI is on only for PDF and PowerPoint', () => {
    fakeClaudeCardsByDefault = true;
    renderPage();
    expect(
      screen.getByText('AI is on for PDF and PowerPoint')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Anthropic writes your AI cards.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/goes to Anthropic's API/)).toBeNull();
  });

  it('turns AI off and records it when an account on AI for PDFs changes company', async () => {
    fakeClaudeCardsByDefault = true;
    stubSave(200);
    const { rerenderPage } = renderPage();
    pickOpenAi();
    await waitFor(() =>
      expect(globalThis.localStorage.getItem('ai-choice-at')).toMatch(/^\d+$/)
    );
    rerenderPage();

    expect(
      screen.getByRole('button', { name: /turn ai on/i })
    ).toHaveTextContent('AI is off');
  });

  it.each([
    { state: 'ready', credits: 250, shown: 1 },
    { state: 'tooFew', credits: 30, shown: 0 },
  ])(
    'shows $shown provider lines to a free account whose bought credits are $state',
    async ({ state, credits, shown }) => {
      fakeLocals = { patreon: false, subscriber: false };
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) =>
          Promise.resolve(
            url === '/api/ai/credits'
              ? new Response(
                  JSON.stringify({
                    credits,
                    used: 0,
                    allowance: 0,
                    usable: false,
                    boughtCreditsPayUploads: state === 'ready',
                    boughtCredits: state,
                    windowEnd: '2027-02-18T00:00:00.000Z',
                    resets: 'pass',
                  }),
                  {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                  }
                )
              : new Response(null, { status: 204 })
          )
        )
      );
      renderPage();
      await screen.findByText(new RegExp(`${credits} AI credits left`));
      expect(
        screen.queryAllByRole('button', { name: /^Change AI/ })
      ).toHaveLength(shown);
    }
  );

  it('locks the change while a file converts', () => {
    renderPage();
    act(() => reportConverting?.(true));
    expect(change()).toBeDisabled();
    act(() => reportConverting?.(false));
    expect(change()).toBeEnabled();
  });
});
