import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom';
import { vi, type Mock } from 'vitest';

import { HomePage } from './HomePage';
import { getAiGift, type AiGiftStatus } from '../../lib/backend/aiGift';
import { getUserLocals } from '../../lib/backend/getUserLocals';
import { mockDevice } from '../../test/mockDevice';

const { SIGNED_OUT_LOCALS } = vi.hoisted(() => ({
  SIGNED_OUT_LOCALS: {
    locals: {
      owner: 0,
      patreon: false,
      subscriber: false,
      subscriptionInfo: { active: false, email: '', linked_email: '' },
    },
    linked_email: '',
    features: { kiUI: false },
  },
}));

vi.mock('../UploadPage/components/UploadForm/helpers/sendUpload');
vi.mock('../../lib/backend/aiGift', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/backend/aiGift')>()),
  getAiGift: vi.fn(async () => ({ state: 'closed', feedbackDue: false })),
}));

vi.mock('../../lib/backend/getUserLocals', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/backend/getUserLocals')>()),
  getUserLocals: vi.fn(async () => SIGNED_OUT_LOCALS),
}));

const trackMock = vi.fn();
vi.mock('../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => trackMock(...args),
}));

function renderHome(isLoggedIn = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Routes>
          <Route
            path="/"
            element={
              <HomePage setErrorMessage={vi.fn()} isLoggedIn={isLoggedIn} />
            }
          />
          <Route path="/upload" element={<p>upload page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const HOME_CSS = readFileSync(join(__dirname, 'HomePage.module.css'), 'utf8');

interface GridRule {
  readonly media: string | null;
  readonly columns: number;
}

function columnsIn(declarations: string): number | null {
  const match = /grid-template-columns:\s*([^;]+);/.exec(declarations);
  if (match == null) return null;
  const repeat = /^repeat\((\d+),/.exec(match[1].trim());
  return repeat == null ? 1 : Number(repeat[1]);
}

function featureGridRules(css: string): GridRule[] {
  const rules: GridRule[] = [];
  const mediaBlock = /@media\s*\(([^)]*)\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g;
  const gridRule = /\.featuresGrid\s*\{([^}]*)\}/g;
  const outside = css.replace(mediaBlock, '');
  for (const [, body] of outside.matchAll(gridRule)) {
    const columns = columnsIn(body);
    if (columns != null) rules.push({ media: null, columns });
  }
  for (const [, media, block] of css.matchAll(mediaBlock)) {
    for (const [, body] of block.matchAll(gridRule)) {
      const columns = columnsIn(body);
      if (columns != null) rules.push({ media, columns });
    }
  }
  return rules;
}

function mediaApplies(media: string | null, viewportWidth: number): boolean {
  if (media == null) return true;
  const [, kind, px] = /(max|min)-width:\s*(\d+)px/.exec(media) ?? [];
  return kind === 'max'
    ? viewportWidth <= Number(px)
    : viewportWidth >= Number(px);
}

function featureGridColumnsAt(viewportWidth: number): number {
  const applying = featureGridRules(HOME_CSS).filter((rule) =>
    mediaApplies(rule.media, viewportWidth)
  );
  if (applying.length === 0) throw new Error('no featuresGrid columns found');
  return applying[applying.length - 1].columns;
}

describe('HomePage feature grid', () => {
  it.each([
    [375, 1],
    [768, 2],
    [1000, 2],
    [1024, 2],
    [1079, 2],
    [1080, 4],
    [1440, 4],
  ])(
    'fills every row at %spx, with %s columns and no orphan tile',
    (width, expectedColumns) => {
      renderHome();
      const section = screen
        .getByRole('heading', { name: 'Other ways to use 2anki' })
        .closest('section');
      if (section == null) throw new Error('feature section not found');
      const tiles = within(section).getAllByRole('link');

      expect(tiles).toHaveLength(8);
      expect(featureGridColumnsAt(width)).toBe(expectedColumns);
      expect(tiles.length % featureGridColumnsAt(width)).toBe(0);
    }
  );
});

describe('HomePage (anonymous)', () => {
  beforeEach(() => {
    trackMock.mockClear();
  });

  it('fires landing_page_viewed once on mount tagged with the home path', () => {
    renderHome();
    expect(
      trackMock.mock.calls.filter(([name]) => name === 'landing_page_viewed')
    ).toEqual([['landing_page_viewed', { path: '/' }]]);
  });

  it('does not also fire the separate AI badge impression on the landing page', () => {
    renderHome();
    expect(
      trackMock.mock.calls.filter(
        ([name]) => name === 'home_ai_anon_badge_viewed'
      )
    ).toHaveLength(0);
  });

  it('does not fire landing_page_viewed for a logged-in visitor', () => {
    renderHome(true);
    expect(trackMock).not.toHaveBeenCalledWith('landing_page_viewed');
  });

  it('renders the mascot as a brand mark', () => {
    renderHome();
    const mascot = document.querySelector('img[src*="mascot"]');
    expect(mascot).toBeInTheDocument();
  });

  it('renders the primary h1', () => {
    renderHome();
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: /flashcards that work in anki/i,
      })
    ).toBeInTheDocument();
  });

  it('renders the upload form drop zone', () => {
    renderHome();
    expect(screen.getByText(/drop your files here/i)).toBeInTheDocument();
  });

  it('offers a Try a sample action in the hero for visitors with no file', () => {
    renderHome();
    expect(screen.getByText('No file yet?')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Try a sample' })
    ).toBeInTheDocument();
  });

  it('keeps the hero focused on conversion — no free-tier limit or open-source brag in the hero', () => {
    renderHome();
    expect(screen.queryByText(/100 cards per month/i)).toBeNull();
    expect(screen.queryByText(/open source/i)).toBeNull();
  });

  it('says only that the cards are clean in the hero line, with no AI drafts sign-up link above the checkbox', () => {
    const { container } = renderHome();
    const hero = container.querySelector('section');
    if (hero == null) throw new Error('hero not rendered');

    expect(
      screen.getByText(
        'Clean cards, ready to study: proper cloze, atomic front and back, no empty backs.'
      )
    ).toBeInTheDocument();
    expect(within(hero).queryByText(/Prefer AI drafts/)).toBeNull();
    expect(
      within(hero).queryByRole('link', { name: /create an account/i })
    ).toBeNull();
  });

  it('links to card options above the upload form so anon visitors can configure first', () => {
    renderHome();
    const link = screen.getByRole('link', { name: 'Card options' });
    expect(link).toHaveAttribute('href', '/card-options');
  });

  it('lists popular conversions linking the Notion pillar, PDF, and the hub', () => {
    renderHome();
    expect(
      screen.getByRole('link', { name: 'Convert Notion to Anki' })
    ).toHaveAttribute('href', '/notion-to-anki');
    expect(
      screen.getByRole('link', { name: 'Convert a PDF to Anki' })
    ).toHaveAttribute('href', '/pdf-to-anki');
    expect(
      screen.getByRole('link', { name: 'Browse every converter' })
    ).toHaveAttribute('href', '/convert');
  });

  it('lists no Auto Sync feature, since the plan is not on sale', () => {
    renderHome();
    expect(
      screen.getByRole('heading', { name: 'Other ways to use 2anki' })
    ).toBeInTheDocument();
    expect(document.querySelector('a[href="/ankify"]')).toBeNull();
    expect(screen.queryByText('Auto Sync')).not.toBeInTheDocument();
  });

  it('renders the three how-it-works steps with icons', () => {
    renderHome();
    expect(screen.getByText('Upload')).toBeInTheDocument();
    expect(screen.getByText('Convert')).toBeInTheDocument();
    expect(screen.getByText('Study')).toBeInTheDocument();
    const svgs = document.querySelectorAll('svg[viewBox="0 0 24 24"]');
    expect(svgs.length).toBeGreaterThanOrEqual(3);
  });

  it('points an iPhone visitor at the app under the Study step', () => {
    const restoreDevice = mockDevice('iphone');
    try {
      renderHome();
      const link = screen.getByRole('link', {
        name: 'On iPhone or iPad? Build decks on your device with the 2anki app →',
      });
      expect(link).toHaveAttribute('href', '/app/');
      fireEvent.click(link);
      expect(trackMock).toHaveBeenCalledWith('home_native_app_link_clicked', {
        placement: 'home_study_step',
      });
    } finally {
      restoreDevice();
    }
  });

  it('shows no app line under the Study step on a Mac', () => {
    const restoreDevice = mockDevice('mac');
    try {
      renderHome();
      expect(screen.getByText('Study')).toBeInTheDocument();
      expect(screen.queryByText(/On iPhone or iPad\?/)).toBeNull();
    } finally {
      restoreDevice();
    }
  });

  it('records the hero app link click with its own placement', () => {
    renderHome();
    fireEvent.click(
      screen.getByRole('link', { name: 'Also on iPhone, iPad & Mac →' })
    );
    expect(trackMock).toHaveBeenCalledWith('home_native_app_link_clicked', {
      placement: 'hero',
    });
  });

  it('renders 3 walkthrough play buttons by default', () => {
    renderHome();
    const playButtons = screen.getAllByRole('button', { name: /play:/i });
    expect(playButtons.length).toBe(3);
  });

  it('renders all 10 walkthrough play buttons after clicking expand', () => {
    renderHome();
    const expandButton = screen.getByRole('button', {
      name: /show all 10 videos/i,
    });
    fireEvent.click(expandButton);
    const playButtons = screen.getAllByRole('button', { name: /play:/i });
    expect(playButtons.length).toBe(10);
  });

  it.each([
    ['How to use cloze deletions', 'en'],
    ['Notion2Anki — Perfekter Workflow fürs Lernen', 'de'],
    ['Notion to Anki — Tutorial en Español', 'es'],
    ['Créer des flashcards Anki avec Notion', 'fr'],
  ])('marks the walkthrough title %s as %s', (title, language) => {
    renderHome();
    fireEvent.click(
      screen.getByRole('button', { name: /show all 10 videos/i })
    );
    expect(
      screen.getByText(title, { selector: 'p' }).closest('[lang]')
    ).toHaveAttribute('lang', language);
  });
});

describe('HomePage and the free AI credits card', () => {
  it('shows the upload form as before, with no modes, when the gift is off', async () => {
    renderHome();

    expect(
      await screen.findByText(/drop your files here/i)
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'As written' })).toBeNull();
    expect(screen.queryByText(/Free account needed/)).toBeNull();
  });
});

describe('HomePage signed-out Claude checkbox', () => {
  const CLAUDE_BOX = 'Let Claude write the cards';
  const SAMPLE_LINE =
    'For notes without headings or toggles. See a free sample first.';
  const GIFT_LINE =
    'For notes without headings or toggles. Holiday special until 31 December, free with an account: 100 credits, one gift per account.';
  const GIFT_OPEN: AiGiftStatus = {
    state: 'open',
    credits: 100,
    hasCredits: false,
    validDays: 7,
    endsAt: '2027-01-02T12:00:00.000Z',
    claimsCloseAt: '2026-12-31T12:00:00.000Z',
    feedbackDue: false,
  };

  const findBox = () => screen.findByRole('checkbox', { name: CLAUDE_BOX });
  const eventCalls = (name: string) =>
    trackMock.mock.calls.filter(([event]) => event === name);

  async function submittedAiFlag(container: HTMLElement): Promise<unknown> {
    const fetchMock: Mock = vi.fn().mockResolvedValue({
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
    const form = container.querySelector('form');
    if (form == null) throw new Error('upload form not rendered');
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    const call = fetchMock.mock.calls.find(
      ([url]) => url === '/api/upload/file'
    );
    const body = call?.[1]?.body as FormData | undefined;
    return body?.get('claude-ai-flashcards');
  }

  beforeEach(() => {
    trackMock.mockClear();
    globalThis.localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    globalThis.localStorage.clear();
  });

  describe('while the gift is open', () => {
    beforeEach(() => {
      vi.mocked(getAiGift).mockResolvedValue(GIFT_OPEN);
    });

    afterEach(() => {
      vi.mocked(getAiGift).mockResolvedValue({
        state: 'closed',
        feedbackDue: false,
      });
    });

    it('shows one unticked checkbox with the gift line, and no As written or With Claude tabs', async () => {
      renderHome();

      expect(await findBox()).not.toBeChecked();
      expect(await screen.findByText(GIFT_LINE)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'As written' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'With Claude' })).toBeNull();
      expect(screen.queryByText(/Free account needed/)).toBeNull();
      expect(screen.getByText(/drop your files here/i)).toBeVisible();
      expect(screen.queryByTestId('ai-notes-dropzone')).toBeNull();
    });

    it('puts the checkbox after the drop zone and before the card options link', async () => {
      const { container } = renderHome();
      const box = await findBox();
      const dropZone = container.querySelector('#upload-panel-local');
      if (dropZone == null) throw new Error('drop zone not rendered');

      expect(
        dropZone.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(
        box.compareDocumentPosition(
          screen.getByRole('link', { name: 'Card options' })
        ) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });

    it('swaps in the gift drop zone and the consent line when ticked, and records the AI mode once', async () => {
      renderHome();
      const box = await findBox();
      await screen.findByText(GIFT_LINE);

      fireEvent.click(box);
      expect(screen.getByTestId('ai-notes-dropzone')).toBeInTheDocument();
      expect(
        screen.getByText(
          /Claude \(Anthropic\) reads the text in your file to write the cards\./
        )
      ).toBeInTheDocument();

      fireEvent.click(box);
      fireEvent.click(box);

      expect(eventCalls('ai_mode_selected')).toEqual([
        ['ai_mode_selected', { surface: 'upload_card', signed_in: false }],
      ]);
    });

    it('stores the choice the upload page reads and names the home page as the surface', async () => {
      renderHome();
      const box = await findBox();

      fireEvent.click(box);
      expect(globalThis.localStorage.getItem('claude-ai-flashcards')).toBe(
        'true'
      );
      fireEvent.click(box);

      expect(globalThis.localStorage.getItem('claude-ai-flashcards')).toBe(
        'false'
      );
      expect(
        trackMock.mock.calls.filter(([event]) =>
          String(event).startsWith('upload_ai_turned_')
        )
      ).toEqual([
        ['upload_ai_turned_on', { surface: '/' }],
        ['upload_ai_turned_off', { surface: '/' }],
      ]);
    });

    it('ticks the box for a returning visitor who chose Claude, without recording a new choice', async () => {
      globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
      renderHome();

      expect(await findBox()).toBeChecked();
      expect(
        await screen.findByTestId('ai-notes-dropzone')
      ).toBeInTheDocument();
      expect(eventCalls('ai_mode_selected')).toEqual([]);
      expect(eventCalls('upload_ai_turned_on')).toEqual([]);
    });

    it('shows a signed-out pass holder the sample line and the form, not the gift', async () => {
      globalThis.localStorage.setItem('2anki_pass_token', 'cs_pass');
      renderHome();
      const box = await findBox();

      expect(await screen.findByText(SAMPLE_LINE)).toBeInTheDocument();
      fireEvent.click(box);

      expect(screen.queryByTestId('ai-notes-dropzone')).toBeNull();
      expect(screen.getByText(/drop your files here/i)).toBeVisible();
    });
  });

  describe('while the gift is closed', () => {
    it('shows the sample line under an unticked box', async () => {
      renderHome();

      expect(await findBox()).not.toBeChecked();
      expect(await screen.findByText(SAMPLE_LINE)).toBeInTheDocument();
    });

    it('sends Claude off by default, as the upload page does', async () => {
      const { container } = renderHome();
      await findBox();

      expect(await submittedAiFlag(container)).toBe('false');
    });

    it('sends Claude on from the form once ticked, with no gift mode recorded', async () => {
      const { container } = renderHome();
      fireEvent.click(await findBox());

      expect(screen.getByText(/drop your files here/i)).toBeVisible();
      expect(await submittedAiFlag(container)).toBe('true');
      expect(eventCalls('ai_mode_selected')).toEqual([]);
    });
  });

  it('sends a ticked upload past the signed-out cap to the pass-first limit wall, as the upload page does', async () => {
    vi.mocked(getUserLocals).mockResolvedValue({
      ...SIGNED_OUT_LOCALS,
      features: { kiUI: false, limitWallPassFirst: true },
    });
    try {
      const { container } = renderHome();
      fireEvent.click(await findBox());
      await waitFor(() =>
        expect(screen.getByText(/drop your files here/i)).toBeVisible()
      );
      const locationStub = {
        href: '',
        origin: 'http://localhost',
      } as Location;
      vi.stubGlobal('location', locationStub);
      const fetchMock: Mock = vi.fn().mockResolvedValue({
        redirected: true,
        url: 'http://localhost/limit?kind=anonymous&cards=184',
        status: 200,
        headers: new Headers({}),
        blob: () => Promise.resolve(new Blob([])),
      });
      vi.stubGlobal('fetch', fetchMock);
      const form = container.querySelector('form');
      if (form == null) throw new Error('upload form not rendered');

      await act(async () => {
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
      });

      await waitFor(() =>
        expect(locationStub.href).toBe('/limit?kind=anonymous&cards=184')
      );
      const call = fetchMock.mock.calls.find(
        ([url]) => url === '/api/upload/file'
      );
      const body = call?.[1]?.body as FormData | undefined;
      expect(body?.get('claude-ai-flashcards')).toBe('true');
    } finally {
      vi.mocked(getUserLocals).mockResolvedValue(SIGNED_OUT_LOCALS);
    }
  });

  it('sends a signed-in visitor to the upload page, with no checkbox on the home page', async () => {
    renderHome(true);

    expect(await screen.findByText('upload page')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: CLAUDE_BOX })).toBeNull();
  });
});

describe('the home page drop zone', () => {
  it('names the formats in one sentence and ends with the deletion line', () => {
    const { container } = renderHome();
    const panel = container.querySelector<HTMLElement>('#upload-panel-local');
    if (panel == null) throw new Error('drop zone not rendered');

    expect(
      within(panel).getByText(
        'Notion export (.zip or the unzipped folder), PDF, Word, PowerPoint, Excel, CSV, Markdown, HTML, EPUB, OPML, or a text file'
      )
    ).toBeInTheDocument();
    expect(within(panel).queryByText('.opml')).not.toBeInTheDocument();
    expect(
      within(panel).queryByText(/Name your columns front and back/)
    ).not.toBeInTheDocument();
    expect(
      within(panel).getByText('Files are deleted after 2 hours.')
    ).toBeInTheDocument();
  });
});

describe('the home hero beside the one-column upload page', () => {
  it('keeps the shared drop zone in its idle box with the sample row and the deletion line', () => {
    const { container } = renderHome();
    const panel = container.querySelector<HTMLElement>('#upload-panel-local');
    if (panel == null) throw new Error('drop zone not rendered');

    expect(panel.className).toMatch(/dropZoneIdle/);
    expect(
      within(panel).getByRole('button', { name: 'Try a sample' })
    ).toBeInTheDocument();
    expect(
      within(panel).getByText('Files are deleted after 2 hours.')
    ).toBeInTheDocument();
  });

  it('keeps its own card options link under the upload card and none of the upload page link row', () => {
    const { container } = renderHome();
    const hero = container.querySelector('section');
    const cardOptions = screen.getByRole('link', { name: 'Card options' });
    const dropZone = container.querySelector('#upload-panel-local');
    if (hero == null || dropZone == null) throw new Error('hero not rendered');

    expect(hero).toContainElement(cardOptions);
    expect(
      dropZone.compareDocumentPosition(cardOptions) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByText('Coming from Notion?')).not.toBeInTheDocument();
  });

  it('shows no "or" divider and no greyed-out cloud buttons in the hero', () => {
    const { container } = renderHome();

    expect(container.querySelector('[class*="divider"]')).toBeNull();
    expect(
      screen
        .queryAllByRole('button', { name: /^(Dropbox|Google Drive)$/ })
        .filter((button) => button.hasAttribute('disabled'))
    ).toEqual([]);
  });
});

describe('the hero copy above the upload card', () => {
  const LOCALES = ['en', 'de', 'es', 'fr', 'it', 'ja', 'nl', 'pl', 'pt', 'ru'];

  it.each(LOCALES)('carries no dash in %s', (locale) => {
    const common = JSON.parse(
      readFileSync(
        join(__dirname, '../../lib/i18n/locales', locale, 'common.json'),
        'utf8'
      )
    );
    const lines = [
      common.home.hero.subtitle,
      common.home.hero.aiBadgeIntro,
      common.upload.page.subtitle,
    ];

    expect(lines.filter((line: string) => /[\u2013\u2014]/.test(line))).toEqual(
      []
    );
  });
});
