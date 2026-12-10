import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import NativeAppPage from './NativeAppPage';
import { AppStoreLinks } from '../../lib/interfaces/AppStoreLinks';

const trackMock = vi.fn();
vi.mock('../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => trackMock(...args),
}));

const getAppStoreLinksMock = vi.fn();
vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({ getAppStoreLinks: getAppStoreLinksMock }),
}));

const renderPage = () =>
  render(
    <HelmetProvider>
      <MemoryRouter>
        <NativeAppPage />
      </MemoryRouter>
    </HelmetProvider>
  );

const callsFor = (name: string) =>
  trackMock.mock.calls.filter(([eventName]) => eventName === name);

const links: AppStoreLinks = {
  available: true,
  iosUrl: 'https://apps.apple.com/app/id6775249373',
  macUrl: 'https://apps.apple.com/app/id6775249373?mt=12',
};

describe('NativeAppPage', () => {
  beforeEach(() => {
    trackMock.mockClear();
    getAppStoreLinksMock.mockReset();
    getAppStoreLinksMock.mockResolvedValue({ available: false });
  });

  it('renders the hero title and body', async () => {
    renderPage();
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: '2anki for iPhone, iPad, and Mac',
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Convert your notes into Anki decks/)
    ).toBeInTheDocument();
  });

  it('renders the marketing sections', () => {
    renderPage();
    expect(
      screen.getByRole('heading', {
        name: 'From file to deck in three steps',
      })
    ).toBeInTheDocument();
    expect(screen.getByText('Parsed on your device')).toBeInTheDocument();
    expect(screen.getByText('Is the app free?')).toBeInTheDocument();
  });

  it.each([
    'Markdown files, PDFs, Notion exports, CSV, OPML, and Kindle highlights are turned into cards on your Mac, iPhone, or iPad. They never leave the device.',
    'The app is free to download. In-app purchases are the Day Pass, Week Pass, Semester Pass, a monthly Pro subscription, and AI credits. Free use has monthly limits: the passes and the subscription lift the card limit and raise the AI allowance.',
    'No account is needed to convert your own files locally. Sign in for the features tied to your account: AI chat, Photo to Deck, live Notion sync, Anki → Notion, your own templates, and sync across devices.',
    'One app covers iPhone, iPad, and Mac. On a Mac, install it from the Mac App Store. A Pro subscription follows your Apple Account to each device.',
  ])('states what the app does: %s', (claim) => {
    renderPage();
    expect(screen.getByText(claim)).toBeInTheDocument();
  });

  it('renders the real iPhone and iPad screenshots with descriptive alt text', () => {
    renderPage();
    const iphoneShot = screen.getByAltText(
      '2anki on iPhone — Make flashcards home screen with drag-and-drop file upload'
    );
    expect(iphoneShot).toHaveAttribute('src', '/app-screenshots/iphone-1.png');
    expect(iphoneShot).toHaveAttribute('loading', 'lazy');

    const ipadShot = screen.getByAltText(
      '2anki on iPad — Make flashcards with the full sidebar of conversion tools'
    );
    expect(ipadShot).toHaveAttribute('src', '/app-screenshots/ipad-1.png');
    expect(ipadShot).toHaveAttribute('loading', 'lazy');
  });

  it('tracks native_app_page_viewed once on mount', () => {
    renderPage();
    expect(callsFor('native_app_page_viewed')).toHaveLength(1);
  });

  it('renders the App Store badge and availability caption when links resolve', async () => {
    getAppStoreLinksMock.mockResolvedValue(links);
    renderPage();

    const badges = await screen.findAllByRole('link', {
      name: 'Download on the App Store',
    });
    expect(badges[0]).toHaveAttribute('href', links.iosUrl);
    expect(badges[0]).toHaveAttribute('target', '_blank');
    expect(badges[0]).toHaveAttribute('rel', 'noopener');
    expect(
      screen.getByText('On the App Store for iPhone, iPad, and Mac.')
    ).toBeInTheDocument();
  });

  it('renders the Mac App Store link when macUrl is present', async () => {
    getAppStoreLinksMock.mockResolvedValue(links);
    renderPage();

    const macLinks = await screen.findAllByRole('link', {
      name: 'Also on the Mac App Store',
    });
    expect(macLinks[0]).toHaveAttribute('href', links.macUrl);
    expect(macLinks[0]).toHaveAttribute('rel', 'noopener');
  });

  it('carries the App Store smart banner tag in the page head', async () => {
    renderPage();
    await waitFor(() =>
      expect(
        document.head.querySelector('meta[name="apple-itunes-app"]')
      ).toHaveAttribute('content', 'app-id=6775249373')
    );
  });

  it('fires native_app_store_clicked with placement on a badge click', async () => {
    getAppStoreLinksMock.mockResolvedValue(links);
    renderPage();

    fireEvent.click(
      (
        await screen.findAllByRole('link', {
          name: 'Download on the App Store',
        })
      )[0]
    );
    expect(callsFor('native_app_store_clicked')).toEqual([
      ['native_app_store_clicked', { store: 'ios', placement: 'hero' }],
    ]);
  });

  it('fires native_app_store_clicked for the footer badge and the Mac link', async () => {
    getAppStoreLinksMock.mockResolvedValue(links);
    renderPage();

    const footerBadge = (
      await screen.findAllByRole('link', { name: 'Download on the App Store' })
    )[1];
    fireEvent.click(footerBadge);

    const macLink = screen.getAllByRole('link', {
      name: 'Also on the Mac App Store',
    })[0];
    fireEvent.click(macLink);

    expect(callsFor('native_app_store_clicked')).toEqual([
      ['native_app_store_clicked', { store: 'ios', placement: 'footer' }],
      ['native_app_store_clicked', { store: 'mac', placement: 'hero' }],
    ]);
  });

  it('shows the availability pill once the App Store links resolve', async () => {
    getAppStoreLinksMock.mockResolvedValue(links);
    renderPage();

    expect(
      await screen.findByText('Now on iPhone, iPad & Mac')
    ).toBeInTheDocument();
  });

  it('hides the availability pill while the app is coming soon', async () => {
    getAppStoreLinksMock.mockResolvedValue({ available: false });
    renderPage();

    await screen.findByText('Coming soon to the App Store');
    expect(screen.queryByText('Now on iPhone, iPad & Mac')).toBeNull();
  });

  it('hides the availability pill before the App Store links load', () => {
    getAppStoreLinksMock.mockReturnValue(new Promise(() => {}));
    renderPage();

    expect(screen.queryByText('Now on iPhone, iPad & Mac')).toBeNull();
  });

  it('keeps a hidden pill slot above the title while the links load', () => {
    getAppStoreLinksMock.mockReturnValue(new Promise(() => {}));
    renderPage();

    const slot = screen.getByRole('heading', {
      level: 1,
    }).previousElementSibling;
    expect(slot).toHaveAttribute('aria-hidden', 'true');
    expect(slot).not.toBeVisible();
  });

  it('fills the same pill slot above the title once the app is available', async () => {
    getAppStoreLinksMock.mockResolvedValue(links);
    renderPage();

    const pill = await screen.findByText('Now on iPhone, iPad & Mac');
    expect(
      screen.getByRole('heading', { level: 1 }).previousElementSibling
    ).toBe(pill);
    expect(pill).not.toHaveAttribute('aria-hidden');
  });

  it('shows the coming-soon notice card with a web CTA when unavailable', async () => {
    getAppStoreLinksMock.mockResolvedValue({ available: false });
    renderPage();

    expect(
      await screen.findByText('Coming soon to the App Store')
    ).toBeInTheDocument();
    const ctas = screen.getAllByRole('link', {
      name: 'Convert a deck on the web',
    });
    expect(ctas[0]).toHaveAttribute('href', '/');
    expect(
      screen.queryByRole('link', { name: 'Download on the App Store' })
    ).not.toBeInTheDocument();
  });
});
