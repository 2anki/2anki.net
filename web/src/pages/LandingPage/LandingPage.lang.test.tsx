import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../lib/i18n';
import LandingPage from './LandingPage';
import pdfCopy from './copy/pdf';
import pdfZuAnkiCopy from './copy/pdf-zu-anki';
import ankiToNotionCopy from './copy/ankiToNotion';
import type { LandingCopy } from './types';
import { CONVERT_LANDING_PAGES } from '../ConvertLandingPage/convertLandingConfig';

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

const untranslatedCopy: LandingCopy = {
  ...(CONVERT_LANDING_PAGES.get('evernote-to-anki') as LandingCopy),
  pathname: '/convert/untranslated-landing-page',
};

function renderLanding(copy: LandingCopy) {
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

function langOf(element: Element | null): string | null {
  return element?.closest('[lang]')?.getAttribute('lang') ?? null;
}

describe('LandingPage block languages under a Japanese app', () => {
  beforeEach(async () => {
    await act(() => i18n.changeLanguage('ja'));
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('marks the translated hero heading with the app language', () => {
    renderLanding(pdfCopy);
    expect(langOf(screen.getByRole('heading', { level: 1 }))).toBe('ja');
  });

  it('marks the English questions, related links and Anki notes as English', () => {
    renderLanding(untranslatedCopy);
    expect(langOf(screen.getByText(untranslatedCopy.faqs[0].q))).toBe('en');
    const related = untranslatedCopy.relatedLinks?.[0];
    expect(langOf(screen.getByText(related?.label ?? ''))).toBe('en');
    const note = untranslatedCopy.whatComesAcross?.[0];
    expect(langOf(screen.getByText(note?.title ?? ''))).toBe('en');
  });

  it('marks an untranslated hero heading as English', () => {
    renderLanding(untranslatedCopy);
    expect(
      langOf(
        screen.getByRole('heading', { level: 1, name: untranslatedCopy.h1 })
      )
    ).toBe('en');
  });

  it('keeps the German steps of a German landing page in German', () => {
    renderLanding(pdfZuAnkiCopy);
    const step = pdfZuAnkiCopy.steps?.[0];
    expect(langOf(screen.getByText(step?.title ?? ''))).toBe('de');
    expect(langOf(screen.getByText(step?.body ?? ''))).toBe('de');
  });

  it('keeps untranslated English page steps in English', () => {
    const untranslated: LandingCopy = {
      ...ankiToNotionCopy,
      pathname: '/untranslated-landing-page',
    };
    renderLanding(untranslated);
    const step = untranslated.steps?.[0];
    expect(langOf(screen.getByText(step?.title ?? ''))).toBe('en');
    expect(langOf(screen.getByText(step?.body ?? ''))).toBe('en');
  });

  it('marks the translated deck-to-Notion questions with the app language', () => {
    renderLanding(ankiToNotionCopy);
    const question = screen.getByText(
      'Notion や Anki のアドオンは必要ですか？'
    );
    expect(langOf(question)).toBe('ja');
  });

  it('marks the German copy of a German landing page as German', () => {
    renderLanding(pdfZuAnkiCopy);
    expect(langOf(screen.getByText(pdfZuAnkiCopy.faqs[0].q))).toBe('de');
    expect(
      langOf(screen.getByRole('heading', { level: 1, name: pdfZuAnkiCopy.h1 }))
    ).toBe('de');
  });
});
