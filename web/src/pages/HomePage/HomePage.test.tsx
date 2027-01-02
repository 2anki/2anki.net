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
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  type NavigateFunction,
} from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom';
import { vi, type Mock } from 'vitest';

import { HomePage } from './HomePage';
import { UploadPage } from '../UploadPage/UploadPage';
import { getAiGift, type AiGiftStatus } from '../../lib/backend/aiGift';
import { getUserLocals } from '../../lib/backend/getUserLocals';
import { mockDevice } from '../../test/mockDevice';
import {
  canonicalHrefs,
  withPrerenderedCanonical,
} from '../../test/prerenderedCanonical';
import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import { useCanonicalLink } from '../../lib/seo/useCanonicalLink';
import { ACCEPTED_EXTENSIONS } from '../UploadPage/helpers/getAcceptedContentTypes';
import { ANONYMOUS_CARD_CAP, FREE_MONTHLY_CARDS } from '../LimitPage/LimitWall';
import enHome from '../../lib/i18n/locales/en/homepage.json';
import giftCardStyles from '../UploadPage/components/AiGiftUploadCard/AiGiftUploadCard.module.css';
import { SUPPORTED_LANGUAGES } from '../../lib/i18n/supportedLanguages';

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

function openQuestion(question: string) {
  const details = screen.getByText(question).closest('details');
  if (details == null) throw new Error('question not rendered');
  act(() => {
    details.open = true;
  });
}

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

const PASS_PRICES = {
  passes: {
    '24h': { amount: 600, currency: 'usd', display: '$6.10' },
    '7d': { amount: 1200, currency: 'usd', display: '$12.10' },
    '120d': { amount: 2900, currency: 'usd', display: '$29.10' },
  },
};

const CHECKOUT_PRICES = {
  cohort: 'v2',
  legacy: false,
  monthly: { cents: 899 },
  annual: { cents: 7200 },
  lockInDeadline: null,
};

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    redirected: false,
    headers: new Headers({ 'Content-Type': 'application/json' }),
    json: () => Promise.resolve(body),
  } as Response;
}

function stubPriceEndpoints(): Mock {
  const fetchMock: Mock = vi.fn(async (url: string) => {
    if (url === '/api/pricing') return jsonResponse(PASS_PRICES);
    if (url === '/api/checkout/prices') return jsonResponse(CHECKOUT_PRICES);
    throw new TypeError('offline');
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function plansSection(): HTMLElement {
  return screen.getByRole('region', { name: 'How many cards are free?' });
}

function demoSection(): HTMLElement {
  return screen.getByRole('region', { name: 'How your notes become cards' });
}

function heroElement(): HTMLElement {
  const heading = screen.getByRole('heading', { level: 1 });
  const hero = heading.parentElement?.parentElement;
  if (hero == null) throw new Error('hero not rendered');
  return hero;
}

const ALLOWANCE_LINE = new RegExp(`\\b${ANONYMOUS_CARD_CAP}\\s+cards?\\b`, 'i');

function expectStripWithoutFormNotes() {
  const strip = screen.getByTestId('home-strip');
  expect(
    within(strip).queryByRole('button', { name: 'Try a sample' })
  ).toBeNull();
  expect(within(strip).queryByText(ALLOWANCE_LINE)).toBeNull();
}

function expectBefore(first: Element, second: Element) {
  expect(
    first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
}

describe('HomePage (anonymous)', () => {
  beforeEach(() => {
    trackMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fires landing_page_viewed once on mount tagged with the home path', () => {
    renderHome();
    expect(
      trackMock.mock.calls.filter(([name]) => name === 'landing_page_viewed')
    ).toEqual([['landing_page_viewed', { path: '/' }]]);
  });

  it('tags the landing view with ref=deck for a visit from a free deck description', () => {
    window.history.pushState({}, '', '/?ref=deck');
    try {
      renderHome();
    } finally {
      window.history.pushState({}, '', '/');
    }
    expect(
      trackMock.mock.calls.filter(([name]) => name === 'landing_page_viewed')
    ).toEqual([['landing_page_viewed', { path: '/', ref: 'deck' }]]);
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
    expect(
      trackMock.mock.calls.filter(([name]) => name === 'landing_page_viewed')
    ).toEqual([]);
  });

  it('gives a logged-in visitor no sample run on the home page', () => {
    renderHome(true);
    expect(screen.queryByRole('button', { name: 'Try a sample' })).toBeNull();
  });

  it('omits the old card-quality subtitle', () => {
    renderHome();
    expect(screen.queryByText(/atomic|no empty backs/i)).toBeNull();
    expect(
      screen.queryByText(/proper cloze, atomic cards, the right note types/)
    ).toBeNull();
  });

  it('renders one h1 with Anki cards in the accent span', () => {
    renderHome();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    const heading = screen.getByRole('heading', {
      level: 1,
      name: 'Turn notes into Anki cards',
    });

    expect(heading).toBeInTheDocument();
    expect(heading.querySelector('svg')).toBeNull();
    expect(heading.querySelectorAll('span')).toHaveLength(1);
    expect(
      within(heading).getByText('Anki cards', { selector: 'span' })
    ).toBeInTheDocument();
  });

  it('shows no decorative image and loads nothing from YouTube', () => {
    const { container } = renderHome();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.innerHTML).not.toMatch(/youtube/i);
  });

  it('renders the inline upload entry before the demo and strip', () => {
    const { container } = renderHome();
    expect(screen.getByText(/drop your files here/i)).toBeInTheDocument();

    const panel = container.querySelector<HTMLElement>('#upload-panel-local');
    const drop = container.querySelector<HTMLElement>('#home-drop');
    if (panel == null || drop == null) {
      throw new Error('drop panel not rendered');
    }

    expect(panel).toHaveAttribute('data-layout', 'inline');
    expect(drop).toHaveAttribute('tabindex', '-1');
    expect(drop).toContainElement(panel);
    expectBefore(screen.getByRole('heading', { level: 1 }), drop);
    expectBefore(drop, demoSection());
    expectBefore(demoSection(), screen.getByTestId('home-strip'));
  });

  it('offers a Try a sample action in the strip for visitors with no file', () => {
    renderHome();
    const strip = screen.getByTestId('home-strip');

    expect(within(strip).getByText('No file yet?')).toBeInTheDocument();
    expect(
      within(strip).getByRole('button', { name: 'Try a sample' })
    ).toBeInTheDocument();
  });

  it('runs Try a sample to the ready screen inside the drop panel, with Convert your own file as the main action', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/upload/sample'
          ? ({
              redirected: false,
              status: 200,
              headers: new Headers({
                'Content-Type': 'application/octet-stream',
                'File-Name': encodeURIComponent('Sample deck.apkg'),
                'X-Card-Count': '8',
              }),
              blob: () => Promise.resolve(new Blob(['deck'])),
            } as unknown as Response)
          : jsonResponse({})
      )
    );
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:deck');
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    try {
      const { container } = renderHome();

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Try a sample' }));
      });

      const panel = container.querySelector('#home-drop') as HTMLElement;
      expect(
        await within(panel).findByText('Your deck is ready')
      ).toBeInTheDocument();
      expect(
        within(panel).getByRole('heading', { name: 'Sample deck' })
      ).toBeInTheDocument();
      expect(
        within(panel).getByRole('button', { name: 'Download deck' })
      ).toBeInTheDocument();
      expect(
        within(panel).getByRole('button', { name: 'Convert your own file' })
      ).toBeInTheDocument();
      expect(
        within(panel).getByText(
          'This sample turns on 3 card options: Treat bold text as input, Multiple choice questions (MCQ), and Overlapping cloze. Turn them on in Card options for your own files.'
        )
      ).toBeInTheDocument();
      expect(panel.querySelector('[data-layout="inline"]')).toBeNull();
      expect(
        within(screen.getByTestId('home-strip')).queryByRole('button', {
          name: 'Try a sample',
        })
      ).toBeNull();
    } finally {
      anchorClick.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('keeps the hero focused on conversion without a sign-up link', () => {
    renderHome();
    const hero = heroElement();

    expect(within(hero).queryByText(/open source/i)).toBeNull();
    expect(
      within(hero).queryByRole('link', { name: /create an account/i })
    ).toBeNull();
    expect(hero).not.toContainElement(plansSection());
  });

  it('draws the verified notes to card example without external media', () => {
    renderHome();
    const demo = demoSection();
    const figure = within(demo).getByRole('figure', {
      name: 'The card in Anki',
    });

    expect(figure).toBeInTheDocument();
    expect(
      within(demo).getAllByText('Which nerve supplies the deltoid?')
    ).toHaveLength(2);
    expect(
      within(demo).getByText('Upper limb: nerves.apkg')
    ).toBeInTheDocument();
    expect(within(demo).getByText('3 cards')).toBeInTheDocument();
    expect(within(figure).getByText('Axillary nerve')).not.toBeVisible();

    fireEvent.click(
      within(figure).getByRole('button', { name: 'Show answer' })
    );
    expect(within(figure).getByText('Axillary nerve')).toBeVisible();
  });

  it('records a card options click from the FAQ answer', () => {
    renderHome();
    openQuestion('Can it make cloze and multiple choice cards?');
    const link = screen.getByRole('link', { name: 'card options' });

    expect(link).toHaveAttribute('href', '/card-options');
    fireEvent.click(link);
    expect(trackMock).toHaveBeenCalledWith('home_card_options_link_clicked');
  });

  it('names Anthropic API as the writer in the no-toggles FAQ answer', () => {
    renderHome();
    openQuestion('My notes have no toggles or headings. Will it work?');

    expect(
      screen.getByText(
        /Anthropic's API reads the text in your file and writes the cards/
      )
    ).toBeVisible();
  });

  it('names OpenAI as the writer in the no-toggles FAQ answer when the session carries an OpenAI choice', async () => {
    vi.mocked(getUserLocals).mockResolvedValue({
      ...SIGNED_OUT_LOCALS,
      aiProviders: { offered: ['anthropic', 'openai'], chosen: 'openai' },
    });
    try {
      renderHome();
      openQuestion('My notes have no toggles or headings. Will it work?');

      expect(
        await screen.findByText(
          /OpenAI's API reads the text in your file and writes the cards/
        )
      ).toBeVisible();
    } finally {
      vi.mocked(getUserLocals).mockResolvedValue(SIGNED_OUT_LOCALS);
    }
  });

  it('lists popular conversions linking the Notion pillar, PDF, and the hub', () => {
    renderHome();
    expect(
      screen.getByRole('link', { name: 'Convert Notion to Anki' })
    ).toHaveAttribute('href', '/notion-to-anki/');
    expect(
      screen.getByRole('link', { name: 'Convert a PDF to Anki' })
    ).toHaveAttribute('href', '/pdf-to-anki/');
    expect(
      screen.getByRole('link', { name: 'Browse every converter' })
    ).toHaveAttribute('href', '/convert/');
  });

  it('lists the AI flashcard generator among popular conversions', () => {
    renderHome();
    expect(
      screen.getByRole('link', { name: 'Make flashcards with AI' })
    ).toHaveAttribute('href', '/ai-flashcard-generator/');
  });

  it('sends a signed-in visitor to the upload page, which has no popular conversions list', () => {
    renderHome(true);
    expect(screen.getByText('upload page')).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Make flashcards with AI' })
    ).toBeNull();
  });

  it('keeps the study link list in the page, after the FAQ', () => {
    renderHome();
    const nav = screen.getByRole('navigation', {
      name: 'Made for what you study',
    });
    const faq = screen.getByRole('heading', {
      name: 'Before you start',
    });

    expect(
      within(nav)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href'))
    ).toEqual([
      '/usmle-anki/',
      '/step1-anki/',
      '/nclex-anki/',
      '/mcat-anki/',
      '/nursing-flashcards/',
      '/anki-for-japanese/',
    ]);
    expectBefore(faq, nav);
  });

  it('links no Auto Sync page, since the plan is not on sale', () => {
    renderHome();
    expect(document.querySelector('a[href="/ankify"]')).toBeNull();
    expect(screen.queryByText('Auto Sync')).not.toBeInTheDocument();
  });

  it('names the supported formats and checks their accepted extensions', () => {
    renderHome();
    const section = screen.getByRole('region', {
      name: 'What you can drop in',
    });
    const extensionFor = new Map([
      ['PDF', '.pdf'],
      ['Word', '.docx'],
      ['Markdown', '.md'],
      ['HTML', '.html'],
      ['EPUB', '.epub'],
      ['plain text', '.txt'],
      ['PowerPoint', '.pptx'],
      ['Excel', '.xlsx'],
      ['CSV', '.csv'],
    ]);
    const named = [
      enHome.formats.documentsDetail,
      enHome.formats.slidesDetail,
    ].flatMap((line) => {
      expect(section).toHaveTextContent(line);
      return line
        .replace(/\.$/, '')
        .split(/,\s*(?:and\s+)?/)
        .map((name) => name.trim());
    });

    expect(named).toHaveLength(extensionFor.size);
    for (const name of named) {
      expect(ACCEPTED_EXTENSIONS).toContain(extensionFor.get(name));
    }

    expect(section).toHaveTextContent(
      'Start with a Notion export, a lecture, or a file of your own notes.'
    );
    expect(section).toHaveTextContent(
      'Drop the .zip export or the unzipped folder.'
    );
    expect(section).toHaveTextContent(
      'PDF, Word, Markdown, HTML, EPUB, and plain text.'
    );
    expect(section).toHaveTextContent('Slides and tables');
    expect(section).toHaveTextContent('PowerPoint, Excel, and CSV.');
    expect(section).toHaveTextContent('OPML.');
    expect(within(section).getByText('.zip')).toBeInTheDocument();
  });

  it('states the upload sizes from the upload limits', () => {
    renderHome();
    expect(
      screen.getByText(
        'Files up to 100 MB are free. A paid plan takes uploads up to about 10 GB.'
      )
    ).toBeInTheDocument();
  });

  it('links photos to photo to deck and a finished deck to print', () => {
    renderHome();
    expect(screen.getByRole('link', { name: 'Photo to deck' })).toHaveAttribute(
      'href',
      '/photo-to-deck'
    );
    expect(
      screen.getByRole('link', { name: 'print it as a PDF' })
    ).toHaveAttribute('href', '/print/');
  });

  it('shows a Notion example with three toggles, note type tabs and no generic study line', () => {
    renderHome();
    const demo = demoSection();
    const source = within(demo).getByRole('group', { name: 'Notion page' });

    expect(within(source).getAllByRole('button')).toHaveLength(3);
    expect(within(demo).getByText('3 toggles')).toBeVisible();
    expect(
      within(within(demo).getByRole('tablist', { name: 'Note types' }))
        .getAllByRole('tab')
        .map((tab) => tab.textContent)
    ).toEqual([
      'Basic',
      'Basic and reversed',
      'Cloze',
      'Overlapping cloze',
      'Type the answer',
      'Multiple choice',
      'Image occlusion',
    ]);
    expect(within(demo).queryByText('Study the cards in Anki.')).toBeNull();
  });

  it('renders no note type demo for a signed-in visitor', () => {
    renderHome(true);

    expect(screen.queryByRole('tablist', { name: 'Note types' })).toBeNull();
  });

  it('points an iPhone visitor at the app under the demo', () => {
    const restoreDevice = mockDevice('iphone');
    try {
      renderHome();
      const link = screen.getByRole('link', {
        name: 'On iPhone or iPad? Build decks on your device with the 2anki app',
      });
      expect(link).toHaveAttribute('href', '/app/');
      expectBefore(screen.getByRole('group', { name: 'Anki deck' }), link);
      fireEvent.click(link);
      expect(trackMock).toHaveBeenCalledWith('home_native_app_link_clicked', {
        placement: 'home_study_step',
      });
    } finally {
      restoreDevice();
    }
  });

  it('shows no iOS app line under the demo on a Mac', () => {
    const restoreDevice = mockDevice('mac');
    try {
      renderHome();
      expect(screen.queryByText(/On iPhone or iPad\?/)).toBeNull();
    } finally {
      restoreDevice();
    }
  });

  it('records the app link click under its own placement, not the hero', () => {
    renderHome();
    const link = screen.getByRole('link', { name: 'Get the app' });

    expect(link).toHaveAttribute('href', '/app/');
    fireEvent.click(link);
    expect(trackMock).toHaveBeenCalledWith('home_native_app_link_clicked', {
      placement: 'home_elsewhere',
    });
  });

  it('describes the app with the app page copy, not a nothing-is-uploaded claim', () => {
    renderHome();
    const block = screen.getByRole('region', {
      name: 'Other ways to make a deck',
    });

    expect(
      within(block).getByText(/They never leave the device\./)
    ).toBeVisible();
    expect(within(block).queryByText(/nothing is uploaded/i)).toBeNull();
    expect(within(block).queryByText(/free on the App Store/)).toBeNull();
  });

  it('links the connector setup instructions', () => {
    renderHome();
    expect(
      screen.getByRole('link', { name: 'Set up the connector' })
    ).toHaveAttribute('href', '/documentation/start-here/use-in-claude/');
  });

  it('copies the connector URL', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    try {
      renderHome();

      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

      expect(writeText).toHaveBeenCalledWith('https://2anki.net/mcp');
      expect(
        await screen.findByRole('button', { name: 'Copied' })
      ).toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('says so when the connector URL cannot be copied', async () => {
    const writeText = vi.fn(() => Promise.reject(new Error('denied')));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    try {
      renderHome();

      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

      expect(
        await screen.findByText(
          'Could not copy. Select the address and copy it yourself.'
        )
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('shows both free card limits in the plans introduction', () => {
    renderHome();
    const section = plansSection();
    const anonymous = within(section).getByText(String(ANONYMOUS_CARD_CAP));
    const free = within(section).getByText(String(FREE_MONTHLY_CARDS));

    expect(anonymous).toBeVisible();
    expect(free).toBeVisible();
    expect(anonymous.tagName).toBe('STRONG');
    expect(free.tagName).toBe('STRONG');
    expect(anonymous.parentElement).toHaveTextContent(
      `Make up to ${ANONYMOUS_CARD_CAP} cards per conversion without an account.`
    );
    expect(free.parentElement).toHaveTextContent(
      `A free account gives you ${FREE_MONTHLY_CARDS} cards a month.`
    );
    expect(
      within(section).getByText(
        'Choose a Day, Week, or Semester Pass, or subscribe to Pro.'
      )
    ).toBeVisible();
  });

  it('keeps card, upload and AI credit limits available without a table', () => {
    renderHome();
    const section = plansSection();
    const details = within(section)
      .getByText('Upload and AI credit limits')
      .closest('details');
    if (details == null) throw new Error('plan limits not rendered');

    act(() => {
      details.open = true;
    });

    expect(within(section).queryByRole('table')).toBeNull();
    expect(section).toHaveTextContent(
      `${ANONYMOUS_CARD_CAP} cards per conversion`
    );
    expect(section).toHaveTextContent(`${FREE_MONTHLY_CARDS} cards a month`);
    expect(details).toHaveTextContent(
      'Without an account or with a free account, uploads are limited to 100 MB. AI credits: Not included.'
    );
    expect(details).toHaveTextContent(
      'Day, Week, or Semester Pass: unlimited cards while the pass lasts. Uploads up to about 10 GB. AI credits: Included.'
    );
    expect(details).toHaveTextContent(
      'Pro: Unlimited. Uploads up to about 10 GB. AI credits: 300 / mo.'
    );
  });

  it('shows no pass or Pro price until the live prices arrive, never a fallback', () => {
    renderHome();
    const section = plansSection();

    expect(section).toHaveTextContent('without an account');
    expect(section).toHaveTextContent('A free account');
    expect(section).toHaveTextContent('Day, Week, or Semester Pass');
    expect(section).toHaveTextContent('Pro');
    expect(section).not.toHaveTextContent(/\$\d/);
    expect(screen.queryByText(/^Prices in USD/)).toBeNull();
  });

  it('reads no checkout price and shows no price while the session is still loading', async () => {
    vi.mocked(getUserLocals).mockImplementation(() => new Promise(() => {}));
    document.documentElement.dataset.auth = '1';
    const fetchMock = stubPriceEndpoints();
    try {
      renderHome();
      await act(async () => {});

      expect(
        fetchMock.mock.calls.filter(([url]) => url === '/api/checkout/prices')
      ).toEqual([]);
      expect(screen.queryByText('$8.99 a month or $72 a year')).toBeNull();
      expect(screen.queryByText('$6.10 · $12.10 · $29.10, once')).toBeNull();
      expect(plansSection()).not.toHaveTextContent(/\$\d/);
      expect(
        within(screen.getByTestId('home-strip')).queryByText(ALLOWANCE_LINE)
      ).toBeNull();
      expect(
        trackMock.mock.calls.filter(([name]) => name === 'landing_page_viewed')
      ).toEqual([['landing_page_viewed', { path: '/' }]]);
    } finally {
      delete document.documentElement.dataset.auth;
      vi.mocked(getUserLocals).mockImplementation(
        async () => SIGNED_OUT_LOCALS
      );
    }
  });

  it('reads no checkout price once the session turns out to be signed in', async () => {
    vi.mocked(getUserLocals).mockImplementation(async () => ({
      ...SIGNED_OUT_LOCALS,
      user: {
        id: 7 as import('@server/data_layer/public/Users').UsersId,
        name: 'Test',
        email: 'test@example.com',
        patreon: false,
      },
    }));
    const fetchMock = stubPriceEndpoints();
    try {
      renderHome();
      await waitFor(() => expect(getUserLocals).toHaveBeenCalled());
      await act(async () => {});

      expect(
        fetchMock.mock.calls.filter(([url]) => url === '/api/checkout/prices')
      ).toEqual([]);
      expect(screen.queryByText('$8.99 a month or $72 a year')).toBeNull();
      expect(screen.queryByText('$6.10 · $12.10 · $29.10, once')).toBeNull();
    } finally {
      vi.mocked(getUserLocals).mockImplementation(
        async () => SIGNED_OUT_LOCALS
      );
    }
  });

  it('shows the live pass and Pro prices once they arrive', async () => {
    stubPriceEndpoints();
    renderHome();
    const section = plansSection();

    expect(
      await within(section).findByText('$6.10 · $12.10 · $29.10, once')
    ).toBeInTheDocument();
    expect(
      await within(section).findByText('$8.99 a month or $72 a year')
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Prices in USD. Checkout can charge in your local currency.'
      )
    ).toBeInTheDocument();
  });

  it('links the plans section to the pricing page', () => {
    renderHome();
    expect(screen.getByRole('link', { name: 'Compare plans' })).toHaveAttribute(
      'href',
      '/pricing/'
    );
  });

  it('answers the account question with the card limits', () => {
    renderHome();
    expect(
      screen.getByText(
        `No. Drop a file and download the deck, with up to ${ANONYMOUS_CARD_CAP} cards per conversion. A free account gives you ${FREE_MONTHLY_CARDS} cards a month.`
      )
    ).toBeInTheDocument();
  });

  it('keeps the conversion link pointing back to the drop panel', () => {
    const { container } = renderHome();
    const cta = screen.getByRole('link', { name: 'Convert a file' });

    expect(cta).toHaveAttribute('href', '#home-drop');
    expect(container.querySelector('#home-drop')).toContainElement(
      container.querySelector('#upload-panel-local')
    );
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
  const CLAUDE_BOX = 'Let AI write the cards';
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

    it('shows one unticked checkbox with the gift line, and no As written or With AI tabs', async () => {
      renderHome();

      expect(await findBox()).not.toBeChecked();
      expect(await screen.findByText(GIFT_LINE)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'As written' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'With AI' })).toBeNull();
      expect(screen.queryByText(/Free account needed/)).toBeNull();
      expect(screen.getByText(/drop your files here/i)).toBeVisible();
      expect(screen.queryByTestId('ai-notes-dropzone')).toBeNull();
    });

    it('draws the gift card without its own frame', async () => {
      renderHome();
      await screen.findByText(GIFT_LINE);

      const card = screen.getByTestId('upload-card');
      expect(card).toHaveClass(giftCardStyles.inPanel);
      expect(card).not.toHaveClass(giftCardStyles.card);
    });

    it('puts the checkbox in the strip after the demo and idle notes', async () => {
      const { container } = renderHome();
      const box = await findBox();
      const panel = container.querySelector('#home-drop');
      const dropZone = container.querySelector('#upload-panel-local');
      const strip = screen.getByTestId('home-strip');
      if (panel == null || dropZone == null) {
        throw new Error('drop panel not rendered');
      }

      expect(panel).not.toContainElement(box);
      expect(strip).toContainElement(box);
      expectBefore(dropZone, demoSection());
      expectBefore(demoSection(), box);
      expectBefore(
        within(strip).getByRole('button', { name: 'Try a sample' }),
        box
      );
    });

    it('swaps in the gift drop zone and the consent line when ticked, and records the AI mode once', async () => {
      renderHome();
      const box = await findBox();
      await screen.findByText(GIFT_LINE);

      fireEvent.click(box);
      expect(screen.getByTestId('ai-notes-dropzone')).toBeInTheDocument();
      expectStripWithoutFormNotes();
      expect(
        screen.getByText(
          /Your file goes to Anthropic's API to write the cards\./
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
      expect(screen.getByTestId('upload-card')).toHaveClass(
        giftCardStyles.inPanel
      );
      expectStripWithoutFormNotes();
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
      const card = screen.getByTestId('upload-card');
      expect(card).toHaveClass(giftCardStyles.passThrough);
      expect(card).not.toHaveClass(giftCardStyles.inPanel);
    });
  });

  describe('while the gift is closed', () => {
    afterEach(() => {
      vi.mocked(getAiGift).mockResolvedValue({
        state: 'closed',
        feedbackDue: false,
      });
    });

    it.each<[string, AiGiftStatus]>([
      ['closed', { state: 'closed', feedbackDue: false }],
      ['at its grant limit', { state: 'full', feedbackDue: false }],
    ])(
      'draws no gift card frame at all inside the drop panel when the gift is %s',
      async (_case, status) => {
        vi.mocked(getAiGift).mockResolvedValue(status);
        renderHome();
        await screen.findByText(SAMPLE_LINE);

        const card = screen.getByTestId('upload-card');
        expect(card).toHaveClass(giftCardStyles.passThrough);
        expect(card).not.toHaveClass(giftCardStyles.inPanel);
      }
    );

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
      const strip = screen.getByTestId('home-strip');
      expect(
        within(strip).getByText(
          "Your file goes to Anthropic's API to write the cards."
        )
      ).toBeInTheDocument();
      expect(
        strip.querySelector('a[href="/documentation/reference/privacy"]')
      ).toBeInTheDocument();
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
  it('keeps the formats description in the label and deletion line in the strip', () => {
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
      within(panel).queryByText('Files are deleted after 2 hours.')
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId('home-strip')).getByText(
        'Files are deleted after 2 hours.'
      )
    ).toBeInTheDocument();
  });
});

describe('the home hero and the shared upload page', () => {
  it('portals the signed-out allowance, sample action and deletion line into the strip', async () => {
    const { container } = renderHome();
    const panel = container.querySelector<HTMLElement>('#upload-panel-local');
    if (panel == null) throw new Error('drop zone not rendered');

    const strip = screen.getByTestId('home-strip');
    expect(panel.className).toMatch(/dropZoneIdle/);
    expect(panel).toHaveAttribute('data-layout', 'inline');
    expect(
      within(strip).getByRole('button', { name: 'Try a sample' })
    ).toBeInTheDocument();
    expect(
      within(strip).getByText('Files are deleted after 2 hours.')
    ).toBeInTheDocument();
    expect(
      within(panel).queryByRole('button', { name: 'Try a sample' })
    ).toBeNull();
    expect(
      await within(strip).findByText(
        new RegExp(`\\b${ANONYMOUS_CARD_CAP}\\s+cards?\\b`, 'i')
      )
    ).toBeInTheDocument();
  });

  it('keeps none of the upload page link row in the hero', () => {
    renderHome();
    const hero = heroElement();

    expect(
      within(hero).queryByRole('link', { name: 'Card options' })
    ).toBeNull();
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

describe('the home page copy', () => {
  const LOCALES = SUPPORTED_LANGUAGES;

  function strings(value: unknown): string[] {
    if (typeof value === 'string') return [value];
    if (value == null || typeof value !== 'object') return [];
    return Object.values(value).flatMap(strings);
  }

  it.each(LOCALES)(
    'carries no dash and no exclamation mark in %s',
    (locale) => {
      const home = JSON.parse(
        readFileSync(
          join(__dirname, '../../lib/i18n/locales', locale, 'homepage.json'),
          'utf8'
        )
      );
      const common = JSON.parse(
        readFileSync(
          join(__dirname, '../../lib/i18n/locales', locale, 'common.json'),
          'utf8'
        )
      );

      expect(
        [
          ...strings(home),
          common.home.hero.subtitle,
          common.upload.page.subtitle,
        ].filter((line) => /[\u2013\u2014!]/.test(line))
      ).toEqual([]);
    }
  );
});

describe('HomePage canonical', () => {
  withPrerenderedCanonical(canonicalUrl('/app'));

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('owns one canonical, the home URL, over a stale prerendered one', () => {
    renderHome();
    expect(canonicalHrefs()).toEqual(['https://2anki.net/']);
  });

  it('gets the home canonical back after navigating to /app and back', () => {
    let navigate: NavigateFunction = () => Promise.resolve();
    function CaptureNavigate() {
      navigate = useNavigate();
      return null;
    }
    function AppPageCanonical() {
      useCanonicalLink(canonicalUrl('/app'));
      return <p>app page</p>;
    }
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MemoryRouter initialEntries={['/app/']}>
          <CaptureNavigate />
          <Routes>
            <Route path="/app" element={<AppPageCanonical />} />
            <Route
              path="/"
              element={
                <HomePage setErrorMessage={vi.fn()} isLoggedIn={false} />
              }
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(canonicalHrefs()).toEqual(['https://2anki.net/app/']);

    act(() => {
      navigate('/');
    });
    expect(canonicalHrefs()).toEqual(['https://2anki.net/']);

    act(() => {
      navigate('/app/');
    });
    expect(canonicalHrefs()).toEqual(['https://2anki.net/app/']);

    act(() => {
      navigate(-1);
    });
    expect(canonicalHrefs()).toEqual(['https://2anki.net/']);
  });
});

describe('HomePage canonical for a signed-in visitor', () => {
  withPrerenderedCanonical(canonicalUrl('/app'));

  beforeEach(() => {
    vi.mocked(getUserLocals).mockResolvedValue({
      ...SIGNED_OUT_LOCALS,
      user: {
        id: 1,
        name: 'Test learner',
        email: 'learner@example.com',
        patreon: false,
      },
    } as Awaited<ReturnType<typeof getUserLocals>>);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('offline')))
    );
  });

  afterEach(() => {
    vi.mocked(getUserLocals).mockResolvedValue(SIGNED_OUT_LOCALS);
    vi.unstubAllGlobals();
  });

  it('redirects to upload and leaves only the upload canonical', async () => {
    const canonicalCounts: number[] = [];
    const observer = new MutationObserver(() => {
      canonicalCounts.push(canonicalHrefs().length);
    });
    observer.observe(document.head, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    let pathname = '';
    function LocationProbe() {
      pathname = useLocation().pathname;
      return null;
    }

    const { unmount } = render(
      <HelmetProvider>
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <MemoryRouter initialEntries={['/']}>
            <LocationProbe />
            <Routes>
              <Route
                path="/"
                element={
                  <HomePage setErrorMessage={vi.fn()} isLoggedIn={true} />
                }
              />
              <Route
                path="/upload"
                element={<UploadPage setErrorMessage={vi.fn()} />}
              />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </HelmetProvider>
    );

    await screen.findByRole('heading', {
      level: 1,
      name: 'Turn your notes into Anki flashcards',
    });
    await waitFor(() =>
      expect(canonicalHrefs()).toEqual(['https://2anki.net/upload/'])
    );
    expect(pathname).toBe('/upload/');
    await act(async () => {});
    observer.disconnect();
    expect(canonicalCounts.length).toBeGreaterThan(0);
    expect(Math.max(...canonicalCounts)).toBeLessThanOrEqual(1);

    unmount();
    expect(canonicalHrefs()).toEqual([]);
  });
});
