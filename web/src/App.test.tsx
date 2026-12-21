import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import {
  canonicalHrefs,
  withPrerenderedCanonical,
} from './test/prerenderedCanonical';

vi.mock('./pages/PricingPage', () => new Promise<never>(() => undefined));

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

test('renders 2anki.net title', () => {
  render(<App />);
  const linkElement = screen.getAllByText(/Notion to Anki/i)[0];
  expect(linkElement).toBeInTheDocument();
});

function navigateInApp(pathname: string) {
  act(() => {
    window.history.pushState(null, '', pathname);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}

async function settleOn(canonical: string) {
  await waitFor(() => expect(canonicalHrefs()).toContain(canonical), {
    timeout: 15000,
  });
}

describe('leaving a prerendered page before its lazy page mounts', () => {
  withPrerenderedCanonical('https://2anki.net/pricing/');

  it.each([
    ['/convert', 'https://2anki.net/convert/'],
    ['/notion-marketplace', 'https://2anki.net/notion-marketplace/'],
    ['/about', 'https://2anki.net/about/'],
  ])(
    'leaves only the %s canonical',
    async (pathname, canonical) => {
      window.history.replaceState(null, '', '/pricing');
      render(<App />);
      expect(canonicalHrefs()).toEqual(['https://2anki.net/pricing/']);

      navigateInApp(pathname);

      await settleOn(canonical);
      expect(canonicalHrefs()).toEqual([canonical]);
    },
    20000
  );

  it('drops the prerendered canonical when the next page sets none', async () => {
    window.history.replaceState(null, '', '/pricing');
    render(<App />);
    expect(canonicalHrefs()).toEqual(['https://2anki.net/pricing/']);

    navigateInApp('/login');

    await waitFor(() => expect(canonicalHrefs()).toEqual([]), {
      timeout: 15000,
    });
  }, 20000);
});

describe('leaving a prerendered Helmet page', () => {
  withPrerenderedCanonical('https://2anki.net/convert/');

  it.each([
    ['/about', 'https://2anki.net/about/'],
    ['/notion-marketplace', 'https://2anki.net/notion-marketplace/'],
  ])(
    'leaves only the %s canonical',
    async (pathname, canonical) => {
      window.history.replaceState(null, '', '/convert');
      render(<App />);
      await waitFor(
        () =>
          expect(
            document.head.querySelector('meta[property="og:url"]')
          ).not.toBeNull(),
        { timeout: 15000 }
      );

      navigateInApp(pathname);

      await settleOn(canonical);
      expect(canonicalHrefs()).toEqual([canonical]);
    },
    20000
  );
});

describe('moving between a prerendered page and a Helmet page', () => {
  withPrerenderedCanonical('https://2anki.net/about/');

  it('keeps one canonical through back and forward', async () => {
    window.history.replaceState(null, '', '/about');
    render(<App />);
    expect(canonicalHrefs()).toEqual(['https://2anki.net/about/']);

    navigateInApp('/convert');
    await settleOn('https://2anki.net/convert/');
    expect(canonicalHrefs()).toEqual(['https://2anki.net/convert/']);

    act(() => window.history.back());
    await settleOn('https://2anki.net/about/');
    expect(canonicalHrefs()).toEqual(['https://2anki.net/about/']);

    act(() => window.history.forward());
    await settleOn('https://2anki.net/convert/');
    expect(canonicalHrefs()).toEqual(['https://2anki.net/convert/']);
  }, 20000);
});
