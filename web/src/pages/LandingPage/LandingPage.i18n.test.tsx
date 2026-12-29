import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../lib/i18n';
import LandingPage from './LandingPage';
import usmleCopy from './copy/usmle';
import nursingCopy from './copy/nursing';
import ankiToNotionCopy from './copy/ankiToNotion';
import notionCopy from './copy/notion';
import pdfCopy from './copy/pdf';
import aiFlashcardGeneratorCopy from './copy/ai-flashcard-generator';
import step1Copy from './copy/step1';
import mcatCopy from './copy/mcat';
import quizletCopy from './copy/quizlet';
import markdownCopy from './copy/markdown';
import nclexCopy from './copy/nclex';
import japaneseCopy from './copy/japanese';
import medicalLectureSlidesCopy from './copy/medical-lecture-slides';
import powerpointCopy from './copy/powerpoint';
import goodnotesCopy from './copy/goodnotes';
import type { LandingCopy } from './types';
import { CONVERT_LANDING_PAGES } from '../ConvertLandingPage/convertLandingConfig';

function renderLandingPage(copy = usmleCopy) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <HelmetProvider>
          <LandingPage copy={copy} setErrorMessage={vi.fn()} />
        </HelmetProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

function langOf(element: Element): string | null {
  return element.closest('[lang]')?.getAttribute('lang') ?? null;
}

describe('LandingPage in German', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('renders the per-page hero heading in German', () => {
    renderLandingPage();
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'USMLE-Step-1- und Step-2-Stapel aus deinen eigenen Notizen',
      })
    ).toBeInTheDocument();
  });

  it('translates the shared how-it-works label', () => {
    renderLandingPage();
    expect(screen.getByText("So funktioniert's")).toBeInTheDocument();
  });

  it('leaves the html lang on the app language for a page without its own language', () => {
    renderLandingPage();
    expect(document.documentElement.lang).toBe('de');
  });

  it('translates the secondary sign-up link', () => {
    renderLandingPage();
    expect(
      screen.getByRole('link', { name: 'kostenlos registrieren' })
    ).toBeInTheDocument();
  });
});

describe('LandingPage example card in German', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('shows the nursing card in German on the nursing page', () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <HelmetProvider>
            <LandingPage copy={nursingCopy} setErrorMessage={vi.fn()} />
          </HelmetProvider>
        </QueryClientProvider>
      </MemoryRouter>
    );
    expect(
      screen.getByRole('figure', { name: 'Eine Beispielkarte' })
    ).toHaveTextContent('Was prüfst du vor der Gabe von Digoxin?');
  });
});

describe('deck-to-Notion landing page in Portuguese', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('pt');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('names Notion in the section heading', () => {
    renderLandingPage(ankiToNotionCopy);
    const heading = screen.getByRole('heading', {
      level: 2,
      name: 'O que você recebe no Notion',
    });
    expect(langOf(heading)).toBe('pt');
  });

  it('renders the what-you-get list in Portuguese', () => {
    renderLandingPage(ankiToNotionCopy);
    const item = screen.getByText('Frente e verso dos cartões');
    expect(langOf(item)).toBe('pt');
    expect(
      screen.getByText(
        'As respostas cloze aparecem em negrito, então cada frase fica completa.'
      )
    ).toBeInTheDocument();
  });

  it('renders the common questions in Portuguese', () => {
    renderLandingPage(ankiToNotionCopy);
    const question = screen.getByText(
      'Preciso de um complemento para o Notion ou o Anki?'
    );
    expect(langOf(question)).toBe('pt');
    expect(screen.queryByText(ankiToNotionCopy.faqs[0].q)).toBeNull();
  });

  it('renders the related links in Portuguese', () => {
    renderLandingPage(ankiToNotionCopy);
    const link = screen.getByRole('link', {
      name: 'Converta páginas do Notion para o Anki',
    });
    expect(link).toHaveAttribute('href', '/notion-to-anki/');
    expect(langOf(link)).toBe('pt');
  });

  it('renders the steps and formats in Portuguese', () => {
    renderLandingPage(ankiToNotionCopy);
    expect(langOf(screen.getByText('Envie seu .apkg'))).toBe('pt');
    expect(langOf(screen.getByText('toggles do Notion na saída'))).toBe('pt');
  });
});

type AnkiToNotionLocale = {
  pages: {
    'anki-to-notion': {
      whatComesAcrossHeading: string;
      whatComesAcross: Record<string, { title: string; body: string }>;
      faqs: Record<string, { q: string; a: string }>;
      relatedLinks: Record<string, string>;
      steps: Record<string, { title: string; body: string }>;
      formats: Record<string, string>;
    };
  };
};

const landingResources = import.meta.glob<AnkiToNotionLocale>(
  '../../lib/i18n/locales/*/landing.json',
  { eager: true, import: 'default' }
);

function ankiToNotionIn(lang: string) {
  return landingResources[`../../lib/i18n/locales/${lang}/landing.json`].pages[
    'anki-to-notion'
  ];
}

describe.each(['de', 'es', 'fr', 'it', 'ja', 'nl', 'pl', 'pt', 'ru', 'zh'])(
  'deck-to-Notion landing page in %s',
  (lang) => {
    beforeEach(async () => {
      await i18n.changeLanguage(lang);
    });

    afterEach(async () => {
      await i18n.changeLanguage('en');
    });

    it('shows every section in the app language, not English', () => {
      renderLandingPage(ankiToNotionCopy);
      const page = ankiToNotionIn(lang);
      const shown = [
        page.whatComesAcrossHeading,
        ...Object.values(page.whatComesAcross).flatMap((item) => [
          item.title,
          item.body,
        ]),
        ...Object.values(page.faqs).flatMap((faq) => [faq.q, faq.a]),
        ...Object.values(page.relatedLinks),
        ...Object.values(page.steps).flatMap((step) => [step.title, step.body]),
        ...Object.values(page.formats),
      ];
      for (const text of shown) {
        expect(langOf(screen.getByText(text))).toBe(lang);
      }
      expect(Object.keys(page.faqs)).toHaveLength(ankiToNotionCopy.faqs.length);
      expect(Object.keys(page.whatComesAcross)).toHaveLength(
        ankiToNotionCopy.whatComesAcross?.length ?? 0
      );
      expect(Object.keys(page.relatedLinks)).toHaveLength(
        ankiToNotionCopy.relatedLinks?.length ?? 0
      );
    });
  }
);

type PageSections = {
  h1: string;
  subhead: string;
  steps?: Record<string, { title: string; body: string }>;
  whatComesAcross: Record<string, { title: string; body: string }>;
  faqs: Record<string, { q: string; a: string }>;
  relatedLinks: Record<string, string>;
  formats?: Record<string, string>;
};

function convertCopy(slug: string): LandingCopy {
  const copy = CONVERT_LANDING_PAGES.get(slug);
  if (copy == null) throw new Error(`no convert page ${slug}`);
  return copy;
}

const pageSections = import.meta.glob<{
  pages: Record<string, PageSections> & {
    'anki-to-notion': { ctaLabel: string };
  };
}>('../../lib/i18n/locales/*/landing.json', {
  eager: true,
  import: 'default',
});

function localePages(lang: string) {
  return pageSections[`../../lib/i18n/locales/${lang}/landing.json`].pages;
}

describe.each(['de', 'es', 'fr', 'it', 'ja', 'nl', 'pl', 'pt', 'ru', 'zh'])(
  'core converter landing pages in %s',
  (lang) => {
    beforeEach(async () => {
      await i18n.changeLanguage(lang);
    });

    afterEach(async () => {
      await i18n.changeLanguage('en');
    });

    it.each<[string, LandingCopy]>([
      ['notion-to-anki', notionCopy],
      ['pdf-to-anki', pdfCopy],
    ])('shows every section of %s in the app language', (pageKey, copy) => {
      renderLandingPage(copy);
      const page = localePages(lang)[pageKey];
      const shown = [
        ...Object.values(page.whatComesAcross).flatMap((item) => [
          item.title,
          item.body,
        ]),
        ...Object.values(page.faqs).flatMap((faq) => [faq.q, faq.a]),
        ...Object.values(page.relatedLinks),
      ];
      for (const text of shown) {
        expect(langOf(screen.getByText(text))).toBe(lang);
      }
      expect(screen.queryByText(copy.faqs[0].q)).toBeNull();
      expect(Object.keys(page.faqs)).toHaveLength(copy.faqs.length);
    });

    it.each([
      'photo-to-anki',
      'screenshot-to-anki',
      'notion-toggles-to-anki',
      'notion-export-to-anki',
      'txt-to-anki',
      'pdf-to-anki',
      'csv-to-anki',
      'html-to-anki',
      'apkg-to-csv',
      'notion-tables-to-anki',
      'lingvist-to-anki',
      'brainscape-to-anki',
      'studystack-to-anki',
      'zorbi-to-anki',
      'pleco-to-anki',
      'language-reactor-to-anki',
      'epub-to-anki',
      'kindle-to-anki',
      'excel-to-anki',
      'word-to-anki',
      'google-slides-to-anki',
      'google-sheets-to-anki',
      'google-docs-to-anki',
      'evernote-to-anki',
      'markdown-to-anki',
      'notion-to-anki',
      'obsidian-to-anki',
      'onenote-to-anki',
    ])('shows every section of convert/%s in the app language', (slug) => {
      const copy = convertCopy(slug);
      renderLandingPage(copy);
      const page = localePages(lang)[`convert-${slug}`];
      const shown = [
        page.subhead,
        ...Object.values(page.steps ?? {}).flatMap((step) => [
          step.title,
          step.body,
        ]),
        ...Object.values(page.whatComesAcross ?? {}).flatMap((item) => [
          item.title,
          item.body,
        ]),
        ...Object.values(page.faqs).flatMap((faq) => [faq.q, faq.a]),
        ...Object.values(page.relatedLinks),
        ...Object.values(page.formats ?? {}),
      ];
      for (const text of shown) {
        for (const element of screen.getAllByText(text)) {
          expect(langOf(element)).toBe(lang);
        }
      }
      expect(
        screen.getByRole('heading', { level: 1, name: page.h1 })
      ).toBeInTheDocument();
      expect(screen.queryByText(copy.faqs[0].q)).toBeNull();
      expect(Object.keys(page.faqs)).toHaveLength(copy.faqs.length);
    });

    it.each<[string, LandingCopy]>([
      ['ai-flashcard-generator', aiFlashcardGeneratorCopy],
      ['usmle-anki', usmleCopy],
      ['step1-anki', step1Copy],
      ['mcat-anki', mcatCopy],
      ['quizlet-to-anki', quizletCopy],
      ['markdown-to-anki', markdownCopy],
      ['nclex-anki', nclexCopy],
      ['nursing-flashcards', nursingCopy],
      ['anki-for-japanese', japaneseCopy],
      ['anki-from-medical-lecture-slides', medicalLectureSlidesCopy],
      ['powerpoint-to-anki', powerpointCopy],
      ['goodnotes-to-anki', goodnotesCopy],
    ])('shows every section of %s in the app language', (pageKey, copy) => {
      renderLandingPage(copy);
      const page = localePages(lang)[pageKey];
      const shown = [
        page.subhead,
        ...Object.values(page.whatComesAcross ?? {}).flatMap((item) => [
          item.title,
          item.body,
        ]),
        ...Object.values(page.faqs).flatMap((faq) => [faq.q, faq.a]),
        ...Object.values(page.relatedLinks),
      ];
      for (const text of shown) {
        for (const element of screen.getAllByText(text)) {
          expect(langOf(element)).toBe(lang);
        }
      }
      expect(
        screen.getByRole('heading', { level: 1, name: page.h1 })
      ).toBeInTheDocument();
      expect(screen.queryByText(copy.faqs[0].q)).toBeNull();
      expect(Object.keys(page.faqs)).toHaveLength(copy.faqs.length);
    });

    it('labels the deck-to-Notion import button in the app language', () => {
      renderLandingPage(ankiToNotionCopy);
      const button = screen.getByRole('link', {
        name: localePages(lang)['anki-to-notion'].ctaLabel,
      });
      expect(langOf(button)).toBe(lang);
      expect(
        screen.queryByRole('link', { name: ankiToNotionCopy.ctaLabel })
      ).toBeNull();
    });
  }
);

describe('deck-to-Notion import button in English', () => {
  it('keeps the English label', () => {
    renderLandingPage(ankiToNotionCopy);
    const button = screen.getByRole('link', { name: 'Start free import' });
    expect(langOf(button)).toBe('en');
  });
});
