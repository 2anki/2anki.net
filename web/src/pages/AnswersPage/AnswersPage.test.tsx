import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  onTestFinished,
} from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { track } from '../../lib/analytics/track';
import AnswersPage, { buildArticleJsonLd, buildFaqJsonLd } from './AnswersPage';
import { ANSWERS_PAGES } from './answersConfig';
import { emitAnswersPages } from '../../../scripts/prerenderLandingPages';
import {
  headValues,
  prerenderOnlyMeta,
  withPrerenderedHead,
} from '../../test/prerenderedHead';

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));
vi.mock('../UploadPage/components/UploadForm/helpers/sendUpload');

function stubDeckServer() {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      Promise.resolve(
        url === '/api/upload/file'
          ? {
              redirected: false,
              status: 200,
              headers: new Headers({
                'Content-Type': 'application/octet-stream',
                'File-Name': encodeURIComponent('Cell biology.apkg'),
                'X-Card-Count': '5',
              }),
              blob: () => Promise.resolve(new Blob(['deck'])),
            }
          : new Response('{}', {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            })
      )
    )
  );
}

async function dropFileOnPage(container: HTMLElement) {
  const input = container.querySelector(
    'input[type="file"]'
  ) as HTMLInputElement;
  Object.defineProperty(input, 'files', {
    value: null,
    writable: true,
    configurable: true,
  });
  input.removeAttribute('required');
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: {
      items: [],
      files: [new File(['notes'], 'cells.txt', { type: 'text/plain' })],
    },
  });
  await act(async () => {
    document.body.dispatchEvent(event);
  });
}

function answerSignedOut() {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            url === '/api/users/debug/locals'
              ? { user: { email_verified: false }, locals: {} }
              : {}
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    )
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
}

function renderAtSlug(slug: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <HelmetProvider>
        <MemoryRouter initialEntries={[`/answers/${slug}`]}>
          <Routes>
            <Route
              path="/answers/:slug"
              element={<AnswersPage setErrorMessage={vi.fn()} />}
            />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>
    </QueryClientProvider>
  );
}

describe('AnswersPage', () => {
  beforeEach(() => {
    vi.mocked(track).mockClear();
  });

  it.each([
    ['pdf-to-anki', 'https://2anki.net/pdf-to-anki/'],
    ['quizlet-to-anki', 'https://2anki.net/answers/quizlet-to-anki/'],
  ])('declares the canonical of /answers/%s as %s', (slug, canonical) => {
    renderAtSlug(slug);

    const links = document.querySelectorAll('link[rel="canonical"]');
    expect([...links].map((link) => link.getAttribute('href'))).toEqual([
      canonical,
    ]);
    expect(
      document.querySelector('meta[property="og:url"]')?.getAttribute('content')
    ).toBe(`https://2anki.net/answers/${slug}/`);
  });

  it('records the page view with its answers path', () => {
    renderAtSlug('pdf-to-anki');
    expect(track).toHaveBeenCalledWith('landing_page_viewed', {
      path: '/answers/pdf-to-anki',
    });
  });

  it('puts an upload box on the ChatGPT page so a visitor can convert there', () => {
    renderAtSlug('chatgpt-to-anki');
    expect(
      screen.getByRole('heading', {
        name: 'Already have notes? Drop a file here and get a deck without connecting anything.',
      })
    ).toBeInTheDocument();
    expect(screen.getByText(/Drop your files here/)).toBeInTheDocument();
  });

  it('puts an upload box on the Gemini page before the article', () => {
    const { container } = renderAtSlug('gemini-to-anki');
    const prompt = screen.getByRole('heading', {
      level: 2,
      name: "Saved Gemini's answer as a .md or .csv file? Drop it here and get a deck.",
    });
    const firstSection = screen.getByRole('heading', {
      level: 2,
      name: 'What the MCP connector is',
    });
    expect(container.querySelector('input[type="file"]')).not.toBeNull();
    expect(
      prompt.compareDocumentPosition(firstSection) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('starts the handwritten notes page in Photo to Deck before the article', async () => {
    answerSignedOut();
    renderAtSlug('handwritten-notes-to-anki');
    const start = await screen.findByRole('link', {
      name: 'Create a free account',
    });
    expect(start.getAttribute('href')).toContain('redirect=%2Fphoto-to-deck');
    const firstSection = screen.getByRole('heading', {
      level: 2,
      name: 'Take a clear photo',
    });
    expect(
      start.compareDocumentPosition(firstSection) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('puts an upload box on the Notion page before the article', () => {
    renderAtSlug('convert-notion-to-anki');
    const prompt = screen.getByRole('heading', {
      level: 2,
      name: 'Have a Notion export? Drop the .zip here and get a deck now.',
    });
    const firstSection = screen.getByRole('heading', {
      level: 2,
      name: 'Format your Notion page for cards',
    });
    expect(screen.getByText(/Drop your files here/)).toBeInTheDocument();
    expect(
      prompt.compareDocumentPosition(firstSection) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  const PAGES_THIS_CHANGE_LEAVES_ALONE = Array.from(ANSWERS_PAGES.values())
    .filter(
      (page) =>
        page.slug !== 'handwritten-notes-to-anki' &&
        page.slug !== 'convert-notion-to-anki'
    )
    .map((page) => [page.slug, page] as const);

  it.each(PAGES_THIS_CHANGE_LEAVES_ALONE)(
    'keeps the "%s" answers page laid out as before',
    (slug, page) => {
      const { container } = renderAtSlug(slug);
      expect(
        screen.queryByRole('link', { name: 'Create a free account' })
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('link', { name: 'Open Photo to Deck' })
      ).not.toBeInTheDocument();
      const expectedHeadings = [
        ...(page.uploadPrompt == null ? [] : [page.uploadPrompt]),
        ...page.sections.map((section) => section.heading),
      ];
      const sectionHeadings = Array.from(container.querySelectorAll('h2'))
        .map((heading) => heading.textContent)
        .slice(0, expectedHeadings.length);
      expect(sectionHeadings).toEqual(expectedHeadings);
      expect(container.querySelector('input[type="file"]') != null).toBe(
        page.uploadPrompt != null
      );
    }
  );

  describe('connecting the assistant from its answers page', () => {
    const CLAUDE_LISTING =
      'https://claude.ai/directory/ea082a6a-58ae-49d8-a8f2-c3d72fa8af35';
    const CHATGPT_LISTING =
      'https://chatgpt.com/plugins/plugin_asdk_app_6ade511a47408191aa79055227166afe';

    it.each([
      [
        'claude-to-anki',
        [
          ['Add 2anki to Claude', CLAUDE_LISTING],
          ['Add 2anki to ChatGPT', CHATGPT_LISTING],
        ],
      ],
      [
        'chatgpt-to-anki',
        [
          ['Add 2anki to ChatGPT', CHATGPT_LISTING],
          ['Add 2anki to Claude', CLAUDE_LISTING],
        ],
      ],
    ])(
      'links /answers/%s to the connector listings before the upload box',
      (slug, expected) => {
        renderAtSlug(slug);
        const links = expected.map(([name]) =>
          screen.getByRole('link', { name })
        );
        expect(links.map((link) => link.getAttribute('href'))).toEqual(
          expected.map(([, href]) => href)
        );
        const uploadPrompt = screen.getByRole('heading', {
          level: 2,
          name: ANSWERS_PAGES.get(slug)!.uploadPrompt,
        });
        expect(
          links[0].compareDocumentPosition(uploadPrompt) &
            Node.DOCUMENT_POSITION_FOLLOWING
        ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      }
    );

    it('records which assistant the visitor chose to connect', () => {
      renderAtSlug('claude-to-anki');
      screen.getByRole('link', { name: 'Add 2anki to Claude' }).click();
      expect(track).toHaveBeenCalledWith('answers_connector_clicked', {
        path: '/answers/claude-to-anki',
        assistant: 'claude',
      });
    });

    it.each(
      Array.from(ANSWERS_PAGES.keys()).filter(
        (slug) => slug !== 'claude-to-anki' && slug !== 'chatgpt-to-anki'
      )
    )('adds no connector link to /answers/%s', (slug) => {
      renderAtSlug(slug);
      expect(screen.queryAllByRole('link', { name: /^Add 2anki to / })).toEqual(
        []
      );
    });
  });

  describe('a finished deck on an answers page', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it('titles the deck one level under the upload section heading', async () => {
      stubDeckServer();
      globalThis.URL.createObjectURL = vi.fn(() => 'blob:deck');
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
        () => {}
      );
      const { container } = renderAtSlug('chatgpt-to-anki');

      await dropFileOnPage(container);

      expect(
        await screen.findByRole(
          'heading',
          { level: 3, name: 'Cell biology' },
          { timeout: 5000 }
        )
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { level: 2, name: 'Cell biology' })
      ).toBeNull();
    });
  });

  it('keeps pages without an upload prompt as articles', () => {
    renderAtSlug('pdf-to-anki');
    expect(screen.queryByText(/Drop your files here/)).not.toBeInTheDocument();
  });

  it('renders the h1 for a known slug', () => {
    const config = ANSWERS_PAGES.get('convert-notion-to-anki');
    renderAtSlug('convert-notion-to-anki');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      config!.h1
    );
  });

  it('renders all section headings for a known slug', () => {
    const config = ANSWERS_PAGES.get('pdf-to-anki');
    renderAtSlug('pdf-to-anki');
    for (const section of config!.sections) {
      expect(screen.getByText(section.heading)).toBeInTheDocument();
    }
  });

  it('renders the not-found page for an unknown slug', () => {
    renderAtSlug('does-not-exist');
    expect(
      screen.getByRole('heading', { name: 'Page not found' })
    ).toBeInTheDocument();
  });

  it('all related links contain ?ref=ai', () => {
    for (const [slug, config] of Array.from(ANSWERS_PAGES.entries())) {
      renderAtSlug(slug);
      for (const link of config.relatedLinks) {
        expect(link.href).toContain('?ref=ai');
      }
    }
  });

  it('renders the notion-to-anki-sync page', () => {
    const config = ANSWERS_PAGES.get('notion-to-anki-sync');
    renderAtSlug('notion-to-anki-sync');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      config!.h1
    );
  });

  it('renders the quizlet-to-anki page', () => {
    const config = ANSWERS_PAGES.get('quizlet-to-anki');
    renderAtSlug('quizlet-to-anki');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      config!.h1
    );
  });

  it('builds Article JSON-LD and never FAQPage or Question', () => {
    const config = ANSWERS_PAGES.get('fsrs-explained')!;
    const raw = buildArticleJsonLd(config);
    const data = JSON.parse(raw);

    expect(data['@type']).toBe('Article');
    expect(data.headline).toBe(config.title);
    expect(data.description).toBe(config.description);
    expect(data.mainEntityOfPage['@id']).toBe(
      `https://2anki.net/answers/${config.slug}`
    );
    expect(raw).not.toContain('FAQPage');
    expect(raw).not.toContain('Question');
  });

  it('maps section headings to articleSection and bodies to articleBody', () => {
    const config = ANSWERS_PAGES.get('convert-notion-to-anki')!;
    const data = JSON.parse(buildArticleJsonLd(config));

    expect(data.articleSection).toEqual(
      config.sections.map((section) => section.heading)
    );
    for (const section of config.sections) {
      expect(data.articleBody).toContain(section.body);
    }
  });

  it('emits Article JSON-LD for every Answers page', () => {
    for (const config of Array.from(ANSWERS_PAGES.values())) {
      const data = JSON.parse(buildArticleJsonLd(config));
      expect(data['@type']).toBe('Article');
    }
  });

  it('returns null FAQ JSON-LD for a page without faqs', () => {
    const config = ANSWERS_PAGES.get('fsrs-explained')!;
    expect(buildFaqJsonLd(config)).toBeNull();
  });

  it('builds FAQPage JSON-LD from faqs', () => {
    const config = ANSWERS_PAGES.get('lecture-notes-to-anki')!;
    const raw = buildFaqJsonLd(config);
    const data = JSON.parse(raw!);

    expect(data['@type']).toBe('FAQPage');
    expect(data.mainEntity).toHaveLength(config.faqs!.length);
    expect(data.mainEntity[0]).toMatchObject({
      '@type': 'Question',
      name: config.faqs![0].q,
      acceptedAnswer: { '@type': 'Answer', text: config.faqs![0].a },
    });
  });

  it('renders the FAQ block on a page with faqs', () => {
    const config = ANSWERS_PAGES.get('word-to-anki')!;
    renderAtSlug('word-to-anki');
    for (const faq of config.faqs!) {
      expect(screen.getByText(faq.q)).toBeInTheDocument();
    }
  });

  it.each([
    'lecture-notes-to-anki',
    'word-to-anki',
    'image-occlusion-anki',
    'google-docs-to-anki',
    'handwritten-notes-to-anki',
    'textbook-to-anki',
    'kindle-highlights-to-anki',
    'language-app-to-anki',
    'obsidian-to-anki',
    'claude-to-anki',
    'chatgpt-to-anki',
    'gemini-to-anki',
  ])('renders the %s page', (slug) => {
    const config = ANSWERS_PAGES.get(slug)!;
    renderAtSlug(slug);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      config.h1
    );
  });
});

describe.each([
  [
    'pdf-to-anki',
    'https://2anki.net/pdf-to-anki/',
    'https://2anki.net/answers/pdf-to-anki/',
  ],
  [
    'quizlet-to-anki',
    'https://2anki.net/answers/quizlet-to-anki/',
    'https://2anki.net/answers/quizlet-to-anki/',
  ],
])(
  'AnswersPage over the prerendered /answers/%s/ head',
  (slug, canonical, ogUrl) => {
    const prerenderedHead = withPrerenderedHead(
      `/answers/${slug}`,
      emitAnswersPages
    );

    it('keeps exactly one canonical', async () => {
      renderAtSlug(slug);
      await screen.findByRole('heading', { level: 1 });
      expect(headValues('link[rel="canonical"]', 'href')).toEqual([canonical]);
    });

    it('keeps exactly one og:url', async () => {
      renderAtSlug(slug);
      await screen.findByRole('heading', { level: 1 });
      expect(headValues('meta[property="og:url"]', 'content')).toEqual([ogUrl]);
    });

    it('keeps the one copy of each tag only the prerender writes', async () => {
      renderAtSlug(slug);
      await screen.findByRole('heading', { level: 1 });
      expect(prerenderOnlyMeta()).toEqual(prerenderOnlyMeta(prerenderedHead()));
    });
  }
);
