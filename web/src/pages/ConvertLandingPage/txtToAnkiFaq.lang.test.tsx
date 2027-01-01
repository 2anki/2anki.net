import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../lib/i18n';
import LandingPage from '../LandingPage/LandingPage';
import type { LandingCopy } from '../LandingPage/types';
import { CONVERT_LANDING_PAGES } from './convertLandingConfig';
import { NON_ENGLISH_LANGUAGES } from '../../lib/i18n/supportedLanguages';

type FaqSection = {
  pages: {
    'convert-txt-to-anki': {
      subhead: string;
      faqs: Record<string, { q: string; a: string }>;
    };
  };
};

const landingResources = import.meta.glob<FaqSection>(
  '../../lib/i18n/locales/*/landing.json',
  { eager: true, import: 'default' }
);

function txtFaqsIn(language: string) {
  return Object.values(
    landingResources[`../../lib/i18n/locales/${language}/landing.json`].pages[
      'convert-txt-to-anki'
    ].faqs
  );
}

const MENTIONS_AI =
  /(?<!\p{L})(KI|IA|ИИ|SI)(?!\p{L})|(?<!\p{Script=Latin})(AI|ＡＩ)(?!\p{Script=Latin})|Claude|人工智能|人工知能|エーアイ|ذكاء\s+(ال)?اصطناعي/u;

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

const txtToAnki = CONVERT_LANDING_PAGES.get('txt-to-anki') as LandingCopy;

function renderTxtToAnki() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <HelmetProvider>
          <LandingPage copy={txtToAnki} setErrorMessage={vi.fn()} />
        </HelmetProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe('the text-file landing FAQ in every other app language', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each(NON_ENGLISH_LANGUAGES)(
    'shows the translated questions and answers under %s',
    async (language) => {
      await act(() => i18n.changeLanguage(language));
      renderTxtToAnki();

      const faqs = txtFaqsIn(language);
      expect(faqs).toHaveLength(txtToAnki.faqs.length);
      for (const faq of faqs) {
        const question = screen.getByText(faq.q);
        expect(question.closest('[lang]')?.getAttribute('lang')).toBe(language);
        expect(screen.getByText(faq.a)).toBeInTheDocument();
      }
      expect(screen.queryByText(txtToAnki.faqs[0].q)).toBeNull();
    }
  );

  it.each([
    'AIクレジットが必要です',
    '次のデッキはAIなしで作成されます',
    '写真を AI で読み取ります',
    'ＡＩ',
    '人工知能',
    'エーアイ',
    'إنشاء البطاقات بالذكاء الاصطناعي',
    'للذكاء الاصطناعي.',
    'ذكاء اصطناعي',
    'KI-Karten',
    'cartes IA',
    'Claude',
  ])('the AI wording guard recognizes %s', (text) => {
    expect(text).toMatch(MENTIONS_AI);
  });

  it.each(['Tab', 'TAIL', 'Mitochondria', 'タブ', 'Thailand'])(
    'the AI wording guard ignores %s',
    (text) => {
      expect(text).not.toMatch(MENTIONS_AI);
    }
  );

  it.each(NON_ENGLISH_LANGUAGES)(
    'promises no AI step in the translated questions and answers under %s',
    (language) => {
      const shown = txtFaqsIn(language).flatMap((faq) => [faq.q, faq.a]);
      expect(shown.filter((text) => MENTIONS_AI.test(text))).toEqual([]);
    }
  );

  it.each(NON_ENGLISH_LANGUAGES)(
    'names the colon and dash separators and the .md limits under %s',
    (language) => {
      const [format, , , , , markdown] = txtFaqsIn(language);
      for (const token of ['::', '：', '80']) {
        expect(format.a).toContain(token);
      }
      expect(markdown.a).toContain('::');
    }
  );

  it.each(NON_ENGLISH_LANGUAGES)(
    'shows a one-line example beside the upload area under %s',
    async (language) => {
      await act(() => i18n.changeLanguage(language));
      const { container } = renderTxtToAnki();

      const subhead =
        landingResources[`../../lib/i18n/locales/${language}/landing.json`]
          .pages['convert-txt-to-anki'].subhead;
      expect(subhead).toContain(' - ');
      expect(subhead).not.toMatch(MENTIONS_AI);
      expect(container.querySelector('#upload')?.textContent).toContain(
        subhead
      );
    }
  );
});
