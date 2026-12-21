import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import { CONVERT_LANDING_PAGES } from '../ConvertLandingPage/convertLandingConfig';
import { answersWithRedirect } from '../../../scripts/internalLinkRedirects';
import ConvertHubPage from './ConvertHubPage';
import i18n from '../../lib/i18n';
import { emitConvertHubPage } from '../../../scripts/prerenderLandingPages';
import {
  headValues,
  prerenderOnlyMeta,
  withPrerenderedHead,
} from '../../test/prerenderedHead';

function renderHub() {
  return render(
    <MemoryRouter initialEntries={['/convert']}>
      <HelmetProvider>
        <ConvertHubPage />
      </HelmetProvider>
    </MemoryRouter>
  );
}

describe('ConvertHubPage', () => {
  it('renders the hub H1', () => {
    renderHub();
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: /convert anything to anki/i,
      })
    ).toBeInTheDocument();
  });

  it('marks the English converter names and blurbs as English under another app language', async () => {
    await i18n.changeLanguage('ja');
    try {
      renderHub();
      const firstList = document.querySelector('ul');
      expect(firstList).toHaveAttribute('lang', 'en');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('links to every converter in CONVERT_LANDING_PAGES', () => {
    renderHub();
    const hrefs = Array.from(screen.getAllByRole('link')).map((link) =>
      link.getAttribute('href')
    );
    for (const copy of Array.from(CONVERT_LANDING_PAGES.values())) {
      expect(hrefs).toContain(`${copy.canonicalPathname ?? copy.pathname}/`);
    }
  });

  it.each([
    '/quizlet-to-anki/',
    '/powerpoint-to-anki/',
    '/goodnotes-to-anki/',
    '/ai-flashcard-generator/',
  ])(
    'links the %s converter page, which has no CONVERT_LANDING_PAGES entry',
    (href) => {
      renderHub();
      const hrefs = Array.from(screen.getAllByRole('link')).map((link) =>
        link.getAttribute('href')
      );
      expect(hrefs).toContain(href);
    }
  );

  it('links every converter at a URL the server answers without a redirect', () => {
    renderHub();
    const hrefs = Array.from(screen.getAllByRole('link')).map(
      (link) => link.getAttribute('href') ?? ''
    );
    expect(hrefs.length).toBeGreaterThan(20);
    expect(hrefs.filter(answersWithRedirect)).toEqual([]);
  });

  it('uses descriptive anchors, never "click here"', () => {
    renderHub();
    for (const link of screen.getAllByRole('link')) {
      expect(link.textContent?.toLowerCase()).not.toContain('click here');
    }
  });
});

describe('ConvertHubPage over the prerendered /convert/ head', () => {
  const URL = 'https://2anki.net/convert/';
  const prerenderedHead = withPrerenderedHead('/convert', emitConvertHubPage);

  it('keeps exactly one canonical', async () => {
    renderHub();
    await screen.findByRole('heading', { level: 1 });
    expect(headValues('link[rel="canonical"]', 'href')).toEqual([URL]);
  });

  it('keeps exactly one og:url', async () => {
    renderHub();
    await screen.findByRole('heading', { level: 1 });
    expect(headValues('meta[property="og:url"]', 'content')).toEqual([URL]);
  });

  it('keeps the one copy of each tag only the prerender writes', async () => {
    renderHub();
    await screen.findByRole('heading', { level: 1 });
    expect(prerenderOnlyMeta()).toEqual(prerenderOnlyMeta(prerenderedHead()));
  });
});
