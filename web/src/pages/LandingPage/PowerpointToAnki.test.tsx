import { act, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import i18n from '../../lib/i18n';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import PowerpointToAnki from './PowerpointToAnki';
import { ACCEPTED_FORMATS } from '../UploadPage/helpers/getAcceptedContentTypes';
import {
  DEFAULT_LANDING_FORMATS,
  DEFAULT_LANDING_STEPS,
} from './landingDefaults';
import powerpointCopy from './copy/powerpoint';
import { NON_ENGLISH_LANGUAGES } from '../../lib/i18n/supportedLanguages';

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

function renderPowerpointToAnki() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <HelmetProvider>
          <PowerpointToAnki setErrorMessage={vi.fn()} />
        </HelmetProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe('PowerpointToAnki', () => {
  it('names PowerPoint in the first How it works step', () => {
    renderPowerpointToAnki();
    const steps = screen.getByRole('heading', { name: 'How it works' })
      .nextElementSibling as HTMLElement;
    const first = within(steps).getAllByRole('listitem')[0];
    expect(first).toHaveTextContent('Drop your .pptx');
    expect(first).toHaveTextContent('Google Slides export');
  });

  it('lists PowerPoint first under Supported formats', () => {
    renderPowerpointToAnki();
    const list = screen.getByRole('heading', { name: 'Supported formats' })
      .nextElementSibling as HTMLElement;
    const items = within(list)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(items).toEqual([
      'PowerPoint',
      'Notion',
      'PDF',
      'Markdown',
      'HTML',
      'CSV',
      'Word',
      'Quizlet',
    ]);
  });

  it('keeps every shared format and adds only PowerPoint', () => {
    expect(powerpointCopy.formats).toEqual([
      'PowerPoint',
      ...DEFAULT_LANDING_FORMATS,
    ]);
  });

  it('changes only the first shared step', () => {
    expect(powerpointCopy.steps?.slice(1)).toEqual(
      DEFAULT_LANDING_STEPS.slice(1)
    );
  });

  it('only promises an extension the upload accepts', () => {
    expect(ACCEPTED_FORMATS).toContain('.pptx');
  });
});

const NON_ENGLISH_LOCALES = NON_ENGLISH_LANGUAGES;

interface LandingSteps {
  title: string;
  body: string;
}

interface LandingNamespace {
  steps: Record<'dropFile' | 'buildsDeck' | 'openInAnki', LandingSteps>;
  pages: Record<string, { steps?: Record<string, LandingSteps> }>;
}

function landingNamespace(locale: string): LandingNamespace {
  return JSON.parse(
    readFileSync(
      join(__dirname, '../../lib/i18n/locales', locale, 'landing.json'),
      'utf8'
    )
  ) as LandingNamespace;
}

function pageSteps(locale: string): LandingSteps[] {
  return Object.values(
    landingNamespace(locale).pages['powerpoint-to-anki'].steps ?? {}
  );
}

function renderedSteps(): HTMLElement[] {
  const heading = screen.getAllByRole('heading', { level: 2 })[0];
  return within(heading.nextElementSibling as HTMLElement).getAllByRole(
    'listitem'
  );
}

describe.each(NON_ENGLISH_LOCALES)('PowerpointToAnki in %s', (locale) => {
  beforeEach(async () => {
    await act(() => i18n.changeLanguage(locale));
  });

  afterEach(async () => {
    await act(() => i18n.changeLanguage('en'));
  });

  it('shows the PowerPoint steps in the app language', () => {
    const translated = pageSteps(locale);
    renderPowerpointToAnki();
    const steps = renderedSteps();
    expect(steps).toHaveLength(3);
    steps.forEach((step, idx) => {
      expect(step).toHaveTextContent(translated[idx].title);
      expect(step).toHaveTextContent(translated[idx].body);
      expect(step.getAttribute('lang')).toBe(locale);
    });
    expect(steps[0]).not.toHaveTextContent(
      powerpointCopy.steps?.[0].title ?? ''
    );
  });

  it('keeps the shared translated wording for the last two steps', () => {
    const namespace = landingNamespace(locale);
    expect(pageSteps(locale).slice(1)).toEqual([
      namespace.steps.buildsDeck,
      namespace.steps.openInAnki,
    ]);
  });

  it('names .pptx in the translated first step', () => {
    const [first] = pageSteps(locale);
    expect(first?.title).toContain('.pptx');
    expect(first?.body).toMatch(/Google[ -]Slides/);
  });
});

describe('PowerpointToAnki in English', () => {
  it('matches the English locale file to the page copy', () => {
    expect(pageSteps('en')).toEqual(powerpointCopy.steps);
  });
});
