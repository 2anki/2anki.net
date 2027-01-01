import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import LandingPage from './LandingPage';
import notionCopy from './copy/notion';
import pdfCopy from './copy/pdf';
import ankiToNotionCopy from './copy/ankiToNotion';
import markdownCopy from './copy/markdown';
import usmleCopy from './copy/usmle';
import nursingCopy from './copy/nursing';
import japaneseCopy from './copy/japanese';
import medicalLectureSlidesCopy from './copy/medical-lecture-slides';
import { ankiFidelityProof } from './copy/ankiFidelityProof';
import powerpointCopy from './copy/powerpoint';
import goodnotesCopy from './copy/goodnotes';
import aiFlashcardGeneratorCopy from './copy/ai-flashcard-generator';
import notionZuAnkiCopy from './copy/notion-zu-anki';
import { FALLBACK_PASS_PRICES } from '../PricingPage/payment.links';
import { CONVERT_LANDING_PAGES } from '../ConvertLandingPage/convertLandingConfig';
import {
  keepLastDeck,
  resetLastDeckStoreForTests,
} from '../../lib/upload/lastDeck';
import { emitLandingPages } from '../../../scripts/prerenderLandingPages';
import {
  headValues,
  prerenderOnlyMeta,
  withPrerenderedHead,
} from '../../test/prerenderedHead';

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

let mockUserLocals: unknown = undefined;
let mockUserLocalsLoading = false;
vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: mockUserLocals,
    isLoading: mockUserLocalsLoading,
  }),
}));

function renderLandingPage(children: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <HelmetProvider>{children}</HelmetProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe('LandingPage', () => {
  it('renders the per-route H1 from the copy file', () => {
    renderLandingPage(
      <LandingPage copy={notionCopy} setErrorMessage={vi.fn()} />
    );
    const heading = screen.getByRole('heading', {
      level: 1,
      name: notionCopy.h1,
    });
    expect(heading).toBeInTheDocument();
  });

  it('renders the UploadForm drop zone above the fold', () => {
    renderLandingPage(
      <LandingPage copy={notionCopy} setErrorMessage={vi.fn()} />
    );
    expect(screen.getByText(/Drop your files here/i)).toBeInTheDocument();
  });

  it('links the secondary CTA to /register with the source param', () => {
    renderLandingPage(
      <LandingPage copy={notionCopy} setErrorMessage={vi.fn()} />
    );
    const link = screen.getByRole('link', { name: /sign up free/i });
    expect(link).toHaveAttribute(
      'href',
      `/register?source=${encodeURIComponent(notionCopy.pathname)}`
    );
  });

  it('answers every question in the open', () => {
    const { container } = renderLandingPage(
      <LandingPage copy={notionCopy} setErrorMessage={vi.fn()} />
    );
    for (const faq of notionCopy.faqs) {
      expect(screen.getByText(faq.q).tagName).toBe('DT');
      expect(screen.getByText(faq.a)).toBeVisible();
    }
    expect(container.querySelector('details')).toBeNull();
  });

  it('states the free limits in a table below the hero', () => {
    renderLandingPage(<LandingPage copy={pdfCopy} setErrorMessage={vi.fn()} />);
    const table = screen.getByRole('table', { name: 'Limits for free use' });
    expect(table).toHaveTextContent('21 per conversion');
    expect(table).toHaveTextContent('100 a month');
    expect(table).not.toHaveTextContent('1 000');
  });

  it('shows the priced Day Pass link and the pass prices in the hero', () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(['passPricing'], {
      passes: {
        '24h': { display: '$5' },
        '120d': { display: '$29' },
      },
    });
    const { container } = render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <HelmetProvider>
            <LandingPage copy={pdfCopy} setErrorMessage={vi.fn()} />
          </HelmetProvider>
        </QueryClientProvider>
      </MemoryRouter>
    );
    const hero = container.querySelector('#upload') as HTMLElement;
    expect(
      within(hero).getByRole('link', { name: 'Get a Day Pass for $5.' })
    ).toHaveAttribute('href', '/pricing/');
    expect(
      within(hero).getByRole('complementary', {
        name: 'Need more than the free limit?',
      })
    ).toHaveTextContent('$29');
    const limits = screen.getByRole('region', { name: 'Limits for free use' });
    expect(limits).not.toHaveTextContent('$5');
  });

  it('keeps the fallback Day Pass price in the hero link when the live price read fails', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new TypeError('network down'));
    const { container } = renderLandingPage(
      <LandingPage copy={pdfCopy} setErrorMessage={vi.fn()} />
    );
    const hero = container.querySelector('#upload') as HTMLElement;
    await waitFor(() =>
      expect(
        within(hero).queryByTestId('landing-pass-prices-reserved')
      ).toBeNull()
    );
    expect(
      within(hero).getByRole('link', {
        name: 'Get a Day Pass for ' + FALLBACK_PASS_PRICES['24h'] + '.',
      })
    ).toHaveAttribute('href', '/pricing/');
    expect(
      within(hero).queryByRole('complementary', {
        name: 'Need more than the free limit?',
      })
    ).toBeNull();
    fetchSpy.mockRestore();
  });

  it('keeps the import cap on the deck-to-Notion page and shows no conversion limits table', () => {
    renderLandingPage(
      <LandingPage copy={ankiToNotionCopy} setErrorMessage={vi.fn()} />
    );
    expect(
      screen.getByText('Free for up to 1000 notes per import')
    ).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('names Notion as the destination in the deck-to-Notion section heading', () => {
    renderLandingPage(
      <LandingPage copy={ankiToNotionCopy} setErrorMessage={vi.fn()} />
    );
    expect(
      screen.getByRole('heading', { level: 2, name: 'What you get in Notion' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'What you actually get in Anki' })
    ).toBeNull();
  });

  it('keeps the Anki heading on a page that builds a deck', () => {
    renderLandingPage(
      <LandingPage copy={notionCopy} setErrorMessage={vi.fn()} />
    );
    expect(
      screen.getByRole('heading', {
        level: 2,
        name: 'What you actually get in Anki',
      })
    ).toBeInTheDocument();
  });

  it('renders the three how-it-works steps with numbered circles', () => {
    renderLandingPage(
      <LandingPage copy={notionCopy} setErrorMessage={vi.fn()} />
    );
    expect(screen.getByText('1')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('lists supported format tags', () => {
    renderLandingPage(
      <LandingPage copy={notionCopy} setErrorMessage={vi.fn()} />
    );
    expect(screen.getByText('Notion')).toBeInTheDocument();
    expect(screen.getByText('PDF')).toBeInTheDocument();
    expect(screen.getByText('Markdown')).toBeInTheDocument();
  });

  it('renders the USMLE h1 and links CTA to the usmle-anki source', () => {
    renderLandingPage(
      <LandingPage copy={usmleCopy} setErrorMessage={vi.fn()} />
    );
    expect(
      screen.getByRole('heading', { level: 1, name: usmleCopy.h1 })
    ).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /sign up free/i });
    expect(link).toHaveAttribute(
      'href',
      `/register?source=${encodeURIComponent(usmleCopy.pathname)}`
    );
  });

  it('renders the nursing h1 and links CTA to the nursing-flashcards source', () => {
    renderLandingPage(
      <LandingPage copy={nursingCopy} setErrorMessage={vi.fn()} />
    );
    expect(
      screen.getByRole('heading', { level: 1, name: nursingCopy.h1 })
    ).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /sign up free/i });
    expect(link).toHaveAttribute(
      'href',
      `/register?source=${encodeURIComponent(nursingCopy.pathname)}`
    );
  });

  it('renders the Japanese h1, the source-wired CTA, and a FAQ', () => {
    renderLandingPage(
      <LandingPage copy={japaneseCopy} setErrorMessage={vi.fn()} />
    );
    expect(
      screen.getByRole('heading', { level: 1, name: japaneseCopy.h1 })
    ).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /sign up free/i });
    expect(link).toHaveAttribute(
      'href',
      `/register?source=${encodeURIComponent(japaneseCopy.pathname)}`
    );
    expect(
      screen.getByText('Can I mine sentences from Notion?')
    ).toBeInTheDocument();
  });

  it('renders the medical lecture slides h1 and links CTA to the correct source', () => {
    renderLandingPage(
      <LandingPage copy={medicalLectureSlidesCopy} setErrorMessage={vi.fn()} />
    );
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: medicalLectureSlidesCopy.h1,
      })
    ).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /sign up free/i });
    expect(link).toHaveAttribute(
      'href',
      `/register?source=${encodeURIComponent(medicalLectureSlidesCopy.pathname)}`
    );
  });

  it('renders the fidelity proof under the "What you actually get in Anki" label', () => {
    renderLandingPage(
      <LandingPage copy={notionCopy} setErrorMessage={vi.fn()} />
    );
    expect(
      screen.getByText('What you actually get in Anki')
    ).toBeInTheDocument();
    for (const item of ankiFidelityProof) {
      expect(screen.getByText(item.title)).toBeInTheDocument();
    }
  });

  it('omits the proof section when the copy has no whatComesAcross', () => {
    const copyWithoutProof = { ...notionCopy, whatComesAcross: undefined };
    renderLandingPage(
      <LandingPage copy={copyWithoutProof} setErrorMessage={vi.fn()} />
    );
    expect(
      screen.queryByText('What you actually get in Anki')
    ).not.toBeInTheDocument();
  });

  it.each([
    [notionCopy, 'https://2anki.net/notion-to-anki/'],
    [pdfCopy, 'https://2anki.net/pdf-to-anki/'],
    [markdownCopy, 'https://2anki.net/markdown-to-anki/'],
  ])(
    'self-references the trailing-slash canonical the prerender emits for %s',
    async (copy, expectedCanonical) => {
      renderLandingPage(<LandingPage copy={copy} setErrorMessage={vi.fn()} />);
      await waitFor(() => {
        const canonical = document.head.querySelector('link[rel="canonical"]');
        expect(canonical).toHaveAttribute('href', expectedCanonical);
      });
    }
  );

  it.each([
    ['notion-to-anki', 'https://2anki.net/notion-to-anki/'],
    ['pdf-to-anki', 'https://2anki.net/pdf-to-anki/'],
    ['markdown-to-anki', 'https://2anki.net/markdown-to-anki/'],
  ])(
    'points the /convert/%s canonical at the top-level slug',
    async (slug, expectedCanonical) => {
      const copy = CONVERT_LANDING_PAGES.get(slug)!;
      renderLandingPage(<LandingPage copy={copy} setErrorMessage={vi.fn()} />);
      await waitFor(() => {
        const canonical = document.head.querySelector('link[rel="canonical"]');
        expect(canonical).toHaveAttribute('href', expectedCanonical);
      });
      const ogUrl = document.head.querySelector('meta[property="og:url"]');
      expect(ogUrl).toHaveAttribute(
        'content',
        `https://2anki.net/convert/${slug}/`
      );
    }
  );

  it('renders the PowerPoint h1 and links CTA to the powerpoint-to-anki source', () => {
    renderLandingPage(
      <LandingPage copy={powerpointCopy} setErrorMessage={vi.fn()} />
    );
    expect(
      screen.getByRole('heading', { level: 1, name: powerpointCopy.h1 })
    ).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /sign up free/i });
    expect(link).toHaveAttribute(
      'href',
      `/register?source=${encodeURIComponent(powerpointCopy.pathname)}`
    );
  });

  it('renders the GoodNotes h1 and links CTA to the goodnotes-to-anki source', () => {
    renderLandingPage(
      <LandingPage copy={goodnotesCopy} setErrorMessage={vi.fn()} />
    );
    expect(
      screen.getByRole('heading', { level: 1, name: goodnotesCopy.h1 })
    ).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /sign up free/i });
    expect(link).toHaveAttribute(
      'href',
      `/register?source=${encodeURIComponent(goodnotesCopy.pathname)}`
    );
  });

  it('renders the Related nav with every relatedLink when the copy has them', () => {
    renderLandingPage(
      <LandingPage copy={notionCopy} setErrorMessage={vi.fn()} />
    );
    const related = screen.getByRole('navigation', { name: 'Related' });
    expect(related).toBeInTheDocument();
    for (const link of notionCopy.relatedLinks ?? []) {
      const anchor = screen.getByRole('link', { name: link.label });
      expect(anchor).toHaveAttribute('href', link.href);
    }
  });

  it('links the Notion Integration Gallery badge to the public gallery listing', () => {
    renderLandingPage(
      <LandingPage copy={notionCopy} setErrorMessage={vi.fn()} />
    );
    const badgeLink = screen.getByRole('link', {
      name: 'Notion Integration Gallery',
    });
    expect(badgeLink).toHaveAttribute(
      'href',
      'https://www.notion.com/connections/2anki'
    );
    expect(badgeLink).toHaveAttribute('target', '_blank');
    expect(badgeLink).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('omits the gallery badge when the copy has no galleryBadge flag', () => {
    renderLandingPage(<LandingPage copy={pdfCopy} setErrorMessage={vi.fn()} />);
    expect(
      screen.queryByRole('link', { name: 'Notion Integration Gallery' })
    ).not.toBeInTheDocument();
  });

  it('omits the Related nav when the copy has no relatedLinks', () => {
    const copyWithoutRelated = { ...notionCopy, relatedLinks: undefined };
    renderLandingPage(
      <LandingPage copy={copyWithoutRelated} setErrorMessage={vi.fn()} />
    );
    expect(
      screen.queryByRole('navigation', { name: 'Related' })
    ).not.toBeInTheDocument();
  });

  it('renders the AI flashcard generator h1 and links CTA to the ai-flashcard-generator source', () => {
    renderLandingPage(
      <LandingPage copy={aiFlashcardGeneratorCopy} setErrorMessage={vi.fn()} />
    );
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: aiFlashcardGeneratorCopy.h1,
      })
    ).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /sign up free/i });
    expect(link).toHaveAttribute(
      'href',
      `/register?source=${encodeURIComponent(aiFlashcardGeneratorCopy.pathname)}`
    );
  });

  it('tells AI flashcard visitors that AI cards come with a paid plan', () => {
    renderLandingPage(
      <LandingPage copy={aiFlashcardGeneratorCopy} setErrorMessage={vi.fn()} />
    );
    expect(
      screen.getByText(
        /The full AI deck comes with any paid plan, from a Day Pass up/
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(/AI cards from PDFs and notes need a paid plan/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /get a Day Pass/i })
    ).toHaveAttribute('href', '/pricing/');
  });

  it('names only the files the no-account AI sample reads in the hero', () => {
    renderLandingPage(
      <LandingPage copy={aiFlashcardGeneratorCopy} setErrorMessage={vi.fn()} />
    );
    expect(
      screen.getByText(
        /With no account, a PDF, Markdown, or text file shows you sample AI cards free/
      )
    ).toBeInTheDocument();
  });

  it('tells AI flashcard visitors that Anki is free to study in', () => {
    renderLandingPage(
      <LandingPage copy={aiFlashcardGeneratorCopy} setErrorMessage={vi.fn()} />
    );
    expect(
      screen.getByText(/Anki is free on Windows, Mac, Linux, and Android/)
    ).toBeInTheDocument();
  });
});

describe('AI flashcard generator hero for every visitor', () => {
  afterEach(() => {
    mockUserLocals = undefined;
  });

  it.each([
    ['signed out', { user: null, locals: {}, features: {} }],
    [
      'signed in free',
      {
        user: { id: 8 },
        locals: { owner: 8, patreon: false, subscriber: false },
        features: {},
      },
    ],
    [
      'paying',
      {
        user: { id: 9 },
        locals: { owner: 9, patreon: false, subscriber: true },
        features: {},
      },
    ],
  ])(
    'shows the sample rule, the paid line and free Anki to a %s visitor',
    (_, locals) => {
      mockUserLocals = locals;
      renderLandingPage(
        <LandingPage
          copy={aiFlashcardGeneratorCopy}
          setErrorMessage={vi.fn()}
        />
      );
      expect(
        screen.getByRole('heading', {
          level: 1,
          name: 'AI flashcard generator for your PDFs, slides, and notes',
        })
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          /With no account, a PDF, Markdown, or text file shows you sample AI cards free\. The full AI deck comes with any paid plan/
        )
      ).toBeInTheDocument();
      expect(
        screen.getByText(/Anki is free on Windows, Mac, Linux, and Android/)
      ).toBeInTheDocument();
    }
  );
});

describe('AI flashcard generator search snippet', () => {
  it('leads the title with the generic generator, not Anki', () => {
    expect(aiFlashcardGeneratorCopy.title).toMatch(/^AI flashcard generator/);
    expect(aiFlashcardGeneratorCopy.title).not.toMatch(/for Anki/);
    expect(aiFlashcardGeneratorCopy.title.length).toBeLessThanOrEqual(60);
  });

  it('offers the free no-account sample and keeps the paid line', () => {
    const { description } = aiFlashcardGeneratorCopy;
    expect(description).toMatch(
      /With no account, a PDF or text file shows sample AI cards free/
    );
    expect(description).toMatch(/The full AI deck comes with a paid plan/);
    expect(description.length).toBeLessThanOrEqual(160);
  });
});

describe('LandingPage home hero', () => {
  it('gives the AI page a sample deck and the trust note, and no mascot', () => {
    const { container } = renderLandingPage(
      <LandingPage copy={aiFlashcardGeneratorCopy} setErrorMessage={vi.fn()} />
    );
    expect(
      container.querySelector('img[src="/mascot/Notion 1.png"]')
    ).toBeNull();
    expect(screen.getByText(/Try a sample/)).toBeInTheDocument();
    expect(screen.getByText(/Independent since 2020/)).toBeInTheDocument();
  });

  it('runs the sample for a signed-in user and names the card options it turned on', async () => {
    mockUserLocals = {
      user: { id: 8, email: 'free@example.com' },
      locals: { owner: 8, patreon: false, subscriber: false },
      features: {},
    };
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        url === '/api/upload/sample'
          ? {
              redirected: false,
              status: 200,
              headers: new Headers({
                'Content-Type': 'application/apkg',
                'Content-Disposition':
                  'attachment; filename="Sample deck.apkg"',
                'X-Card-Count': '18',
              }),
              blob: () => Promise.resolve(new Blob(['fake'])),
            }
          : new Response('{}', {
              status: 404,
              headers: { 'Content-Type': 'application/json' },
            })
      )
    );
    vi.stubGlobal('fetch', fetchMock);
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');

    try {
      renderLandingPage(
        <LandingPage
          copy={aiFlashcardGeneratorCopy}
          setErrorMessage={vi.fn()}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Try a sample' }));

      expect(
        await screen.findByText(
          'This sample turns on 3 card options: Treat bold text as input, Multiple choice questions (MCQ), and Overlapping cloze. Turn them on in Card options for your own files.'
        )
      ).toBeInTheDocument();
    } finally {
      mockUserLocals = undefined;
      vi.unstubAllGlobals();
    }
  });

  it('keeps the plain hero on pages without it', () => {
    const { container } = renderLandingPage(
      <LandingPage copy={notionCopy} setErrorMessage={vi.fn()} />
    );
    expect(
      container.querySelector('img[src="/mascot/Notion 1.png"]')
    ).toBeNull();
    expect(screen.queryByText(/Try a sample/)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Independent since 2020/)
    ).not.toBeInTheDocument();
  });
});

describe('Notion pillar page', () => {
  it('routes authority to the toggle and export intent pages', () => {
    const hrefs = (notionCopy.relatedLinks ?? []).map((link) => link.href);
    expect(hrefs).toContain('/convert/notion-toggles-to-anki/');
    expect(hrefs).toContain('/convert/notion-export-to-anki/');
  });

  it('answers the export, database, and cloze intents in its FAQ', () => {
    const questions = notionCopy.faqs.map((faq) => faq.q);
    expect(questions).toContain(
      'Can I convert a Notion export without connecting?'
    );
    expect(questions).toContain('Can I convert a Notion database?');
    expect(questions).toContain('How do I make cloze cards from Notion?');
  });
});

describe('LandingPage funnel instrumentation', () => {
  it.each([
    [notionCopy, notionCopy.pathname],
    [pdfCopy, pdfCopy.pathname],
  ])(
    'fires landing_page_viewed once on mount tagged with the page path',
    async (copy, expectedPath) => {
      const { track } = await import('../../lib/analytics/track');
      const trackMock = vi.mocked(track);
      trackMock.mockClear();

      renderLandingPage(<LandingPage copy={copy} setErrorMessage={vi.fn()} />);

      const calls = trackMock.mock.calls.filter(
        ([name]) => name === 'landing_page_viewed'
      );
      expect(calls).toEqual([['landing_page_viewed', { path: expectedPath }]]);
    }
  );
});

describe('LandingPage anonymous AI choice', () => {
  const CLAUDE_OPTION = 'Let AI write the cards';

  afterEach(() => {
    mockUserLocals = undefined;
    globalThis.localStorage.clear();
  });

  it('shows one unticked Claude checkbox with the sample line on a format page, and the consent line once ticked', () => {
    mockUserLocals = { features: {} };
    renderLandingPage(<LandingPage copy={pdfCopy} setErrorMessage={vi.fn()} />);
    expect(screen.getByLabelText(CLAUDE_OPTION)).not.toBeChecked();
    expect(screen.queryAllByRole('radio')).toEqual([]);
    expect(
      screen.getByText(
        'For notes without headings or toggles. See a free sample first.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/goes to Anthropic's API/)).toBeNull();

    fireEvent.click(screen.getByLabelText(CLAUDE_OPTION));

    expect(
      screen.getByText(
        /Your file goes to Anthropic's API to write the cards\. Anthropic does not train on API data\. With the box unticked, 2anki sends nothing to AI\./
      )
    ).toBeInTheDocument();
  });

  it('keeps AI off until the visitor picks it, then records the page it was picked on', async () => {
    const { track } = await import('../../lib/analytics/track');
    mockUserLocals = { features: {} };
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    renderLandingPage(<LandingPage copy={pdfCopy} setErrorMessage={vi.fn()} />);
    expect(globalThis.localStorage.getItem('claude-ai-flashcards')).toBeNull();

    fireEvent.click(screen.getByLabelText(CLAUDE_OPTION));

    expect(globalThis.localStorage.getItem('claude-ai-flashcards')).toBe(
      'true'
    );
    expect(trackMock).toHaveBeenCalledWith('upload_ai_turned_on', {
      surface: pdfCopy.pathname,
    });
  });

  it('shows the one Claude checkbox, and no second AI checkbox, on the AI page', () => {
    mockUserLocals = { features: {} };
    renderLandingPage(
      <LandingPage copy={aiFlashcardGeneratorCopy} setErrorMessage={vi.fn()} />
    );
    expect(screen.getAllByRole('checkbox')).toEqual([
      screen.getByLabelText(CLAUDE_OPTION),
    ]);
    expect(screen.getByLabelText(CLAUDE_OPTION)).not.toBeChecked();
  });

  it('is hidden for a signed-in visitor', () => {
    mockUserLocals = {
      user: { id: 7 },
      features: {},
    };
    renderLandingPage(<LandingPage copy={pdfCopy} setErrorMessage={vi.fn()} />);
    expect(screen.queryByLabelText(CLAUDE_OPTION)).toBeNull();
  });
});

describe('LandingPage AI choice while user locals load', () => {
  const CLAUDE_OPTION = 'Let AI write the cards';

  beforeEach(() => {
    mockUserLocals = undefined;
    mockUserLocalsLoading = true;
  });

  afterEach(() => {
    mockUserLocalsLoading = false;
    delete document.documentElement.dataset.auth;
    globalThis.localStorage.clear();
  });

  it('shows the choice from the first render for a visitor with no session', () => {
    renderLandingPage(<LandingPage copy={pdfCopy} setErrorMessage={vi.fn()} />);
    expect(screen.getByLabelText(CLAUDE_OPTION)).not.toBeChecked();
  });

  it('shows no choice on a page the server marked signed in', () => {
    document.documentElement.dataset.auth = '1';
    renderLandingPage(<LandingPage copy={pdfCopy} setErrorMessage={vi.fn()} />);
    expect(screen.queryByLabelText(CLAUDE_OPTION)).toBeNull();
  });
});

describe('LandingPage last deck for a signed-out pass holder', () => {
  afterEach(() => {
    mockUserLocals = undefined;
    vi.unstubAllGlobals();
    resetLastDeckStoreForTests();
  });

  it('offers the last deck on the landing page drop zone', async () => {
    vi.stubGlobal('indexedDB', undefined);
    resetLastDeckStoreForTests();
    await keepLastDeck({
      recoveryToken: '0b6f2c1e-3a4d-4e5f-8a9b-1c2d3e4f5a6b',
      deckName: 'Biology.apkg',
    });
    mockUserLocals = { user: null, locals: {}, features: {} };

    renderLandingPage(<LandingPage copy={pdfCopy} setErrorMessage={vi.fn()} />);

    expect(
      await screen.findByText(/can be downloaded again until/)
    ).toHaveTextContent(/^Your last deck, Biology,/);
    expect(screen.getByRole('button', { name: 'Download' })).toBeVisible();
  });
});

describe.each([
  [
    '/notion-to-anki',
    notionCopy,
    'https://2anki.net/notion-to-anki/',
    'https://2anki.net/notion-to-anki/',
  ],
  [
    '/convert/pdf-to-anki',
    CONVERT_LANDING_PAGES.get('pdf-to-anki')!,
    'https://2anki.net/pdf-to-anki/',
    'https://2anki.net/convert/pdf-to-anki/',
  ],
])(
  'LandingPage over the prerendered %s head',
  (pathname, copy, canonical, ogUrl) => {
    const prerenderedHead = withPrerenderedHead(pathname, emitLandingPages);

    beforeEach(() => {
      mockUserLocals = undefined;
      mockUserLocalsLoading = false;
    });

    async function renderOverPrerenderedHead() {
      renderLandingPage(<LandingPage copy={copy} setErrorMessage={vi.fn()} />);
      await screen.findByRole('heading', { level: 1 });
    }

    it('keeps exactly one canonical', async () => {
      await renderOverPrerenderedHead();
      expect(headValues('link[rel="canonical"]', 'href')).toEqual([canonical]);
    });

    it('keeps exactly one og:url', async () => {
      await renderOverPrerenderedHead();
      expect(headValues('meta[property="og:url"]', 'content')).toEqual([ogUrl]);
    });

    it('keeps the one copy of each tag only the prerender writes', async () => {
      await renderOverPrerenderedHead();
      expect(prerenderOnlyMeta()).toEqual(prerenderOnlyMeta(prerenderedHead()));
    });
  }
);

describe('LandingPage example card', () => {
  function exampleCard() {
    return screen.getByRole('figure', { name: 'An example card' });
  }

  it('shows a nursing card on the nursing page', () => {
    renderLandingPage(
      <LandingPage copy={nursingCopy} setErrorMessage={vi.fn()} />
    );
    expect(exampleCard()).toHaveTextContent(
      'What should you check before giving digoxin?'
    );
    expect(exampleCard()).toHaveTextContent('Nursing::Pharmacology');
    expect(exampleCard()).not.toHaveTextContent(
      'Which nerve supplies the deltoid?'
    );
  });

  it('shows a toggle-shaped card on the Notion toggles converter page', () => {
    renderLandingPage(
      <LandingPage
        copy={CONVERT_LANDING_PAGES.get('notion-toggles-to-anki')!}
        setErrorMessage={vi.fn()}
      />
    );
    expect(exampleCard()).toHaveTextContent(
      'What is the pH of pure water at 25 °C?'
    );
  });

  it.each([
    ['anki-to-notion', ankiToNotionCopy],
    ['excel-to-anki', CONVERT_LANDING_PAGES.get('excel-to-anki')!],
    ['notion-zu-anki', notionZuAnkiCopy],
  ])('keeps the generic card on %s, which has no example', (_, copy) => {
    renderLandingPage(<LandingPage copy={copy} setErrorMessage={vi.fn()} />);
    expect(exampleCard()).toHaveTextContent(
      'Which nerve supplies the deltoid?'
    );
  });
});
