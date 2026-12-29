import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import NativeAppPage from './NativeAppPage';
import { NON_ENGLISH_LANGUAGES } from '../../lib/i18n/supportedLanguages';

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

const getAppStoreLinksMock = vi.fn();
vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({ getAppStoreLinks: getAppStoreLinksMock }),
}));

const marketingModules = import.meta.glob(
  '../../lib/i18n/locales/*/marketing.json',
  { eager: true }
) as Record<string, { default: { nativeApp: { featuresHeading: string } } }>;

const featuresHeading = (lang: string) =>
  marketingModules[`../../lib/i18n/locales/${lang}/marketing.json`].default
    .nativeApp.featuresHeading;

const renderPage = () =>
  render(
    <HelmetProvider>
      <MemoryRouter>
        <NativeAppPage />
      </MemoryRouter>
    </HelmetProvider>
  );

describe('NativeAppPage reach', () => {
  beforeEach(() => {
    getAppStoreLinksMock.mockReset();
    getAppStoreLinksMock.mockReturnValue(new Promise(() => {}));
  });

  it('offers neither store links nor the web fallback while links load', () => {
    renderPage();
    expect(
      screen.queryByRole('link', { name: /App Store/ })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Convert a deck on the web' })
    ).not.toBeInTheDocument();
  });

  it('keeps the document title and meta description', async () => {
    renderPage();
    await waitFor(() =>
      expect(document.title).toBe('2anki for iPhone, iPad, and Mac')
    );
    expect(
      document
        .querySelector('meta[name="description"]')
        ?.getAttribute('content')
    ).toBe(
      'Convert your notes and files into Anki decks on iPhone, iPad, and Mac. Markdown, PDF, Notion, CSV, OPML, Kindle — parsed on your device. On the App Store for iPhone, iPad, and Mac.'
    );
  });

  it.each(NON_ENGLISH_LANGUAGES)(
    '%s translates the features heading',
    (lang) => {
      expect(featuresHeading(lang)).not.toBe(featuresHeading('en'));
    }
  );
});
