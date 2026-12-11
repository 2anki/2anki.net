import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CookieBanner } from './CookieBanner';

const gtag = vi.fn();

function renderBanner() {
  return render(
    <MemoryRouter>
      <CookieBanner />
    </MemoryRouter>
  );
}

beforeEach(() => {
  (globalThis as { gtag?: unknown }).gtag = gtag;
  document.documentElement.dataset.consentRegion = 'eea';
});

afterEach(() => {
  gtag.mockReset();
  document.cookie = 'cookie_consent=; Max-Age=0; Path=/';
  delete document.documentElement.dataset.consentRegion;
  delete (globalThis as { gtag?: unknown }).gtag;
});

describe('CookieBanner', () => {
  it('shows both choices with equal weight to an EEA visitor who has not chosen', () => {
    renderBanner();

    expect(screen.getByTestId('cookie-banner')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Accept all' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Only necessary' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Privacy policy' })
    ).toHaveAttribute('href', '/documentation/reference/privacy');
  });

  it('keeps its region name, copy and button order', () => {
    renderBanner();

    const region = screen.getByRole('region', { name: 'Cookies on 2anki' });
    expect(region).toHaveTextContent(
      'Cookies on 2anki' +
        'We use cookies to see which pages bring people here and to measure our ads. Nothing is sold. You can change this any time in Account. Privacy policy'
    );
    expect(
      screen.getAllByRole('button').map((button) => button.textContent)
    ).toEqual(['Only necessary', 'Accept all']);
  });

  it('stays hidden outside the EEA', () => {
    document.documentElement.dataset.consentRegion = 'other';

    renderBanner();

    expect(screen.queryByTestId('cookie-banner')).not.toBeInTheDocument();
  });

  it('stays hidden once a choice is stored', () => {
    document.cookie = 'cookie_consent=denied; Path=/';

    renderBanner();

    expect(screen.queryByTestId('cookie-banner')).not.toBeInTheDocument();
  });

  it('accepting stores granted, updates gtag consent and closes', () => {
    renderBanner();

    fireEvent.click(screen.getByRole('button', { name: 'Accept all' }));

    expect(document.cookie).toContain('cookie_consent=granted');
    expect(gtag).toHaveBeenCalledWith(
      'consent',
      'update',
      expect.objectContaining({ ad_storage: 'granted' })
    );
    expect(screen.queryByTestId('cookie-banner')).not.toBeInTheDocument();
  });

  it('declining stores denied and closes', () => {
    renderBanner();

    fireEvent.click(screen.getByRole('button', { name: 'Only necessary' }));

    expect(document.cookie).toContain('cookie_consent=denied');
    expect(gtag).toHaveBeenCalledWith(
      'consent',
      'update',
      expect.objectContaining({ ad_storage: 'denied' })
    );
    expect(screen.queryByTestId('cookie-banner')).not.toBeInTheDocument();
  });

  it('is reachable by keyboard', () => {
    renderBanner();
    const decline = screen.getByRole('button', { name: 'Only necessary' });
    decline.focus();
    expect(decline).toHaveFocus();
  });
});

describe('CookieBanner page space', () => {
  let bannerHeight = 0;
  let resizeBanner: (() => void) | null = null;
  let observersCreated = 0;
  let phoneLayout = true;

  function reservedOnRoot(): string {
    return document.documentElement.style.getPropertyValue(
      '--cookie-banner-reserve'
    );
  }

  function bannerRect(): DOMRect {
    const top = bannerHeight === 0 ? 0 : globalThis.innerHeight - bannerHeight;
    return {
      top,
      bottom: top + bannerHeight,
      height: bannerHeight,
      left: 0,
      right: bannerHeight === 0 ? 0 : 320,
      width: bannerHeight === 0 ? 0 : 320,
      x: 0,
      y: top,
      toJSON: () => ({}),
    };
  }

  beforeEach(() => {
    bannerHeight = 172;
    resizeBanner = null;
    observersCreated = 0;
    phoneLayout = true;
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 480px)' && phoneLayout,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        return this.dataset.testid === 'cookie-banner'
          ? bannerRect()
          : new DOMRect(0, 0, 0, 0);
      }
    );
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          observersCreated += 1;
          resizeBanner = callback;
        }
        observe() {}
        unobserve() {}
        disconnect() {
          resizeBanner = null;
        }
      }
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.style.removeProperty('padding-bottom');
    document.documentElement.style.removeProperty('--cookie-banner-reserve');
  });

  it('pads the bottom of the page by the space the banner covers', () => {
    renderBanner();

    expect(document.body.style.paddingBottom).toBe('172px');
  });

  it('exposes the reserved space to fixed and full-height layouts', () => {
    renderBanner();

    expect(reservedOnRoot()).toBe('172px');
  });

  it('reserves nothing when a cookie-notice filter hides the banner', () => {
    bannerHeight = 0;

    renderBanner();

    expect(document.body.style.paddingBottom).toBe('');
    expect(reservedOnRoot()).toBe('');
  });

  it('gives the space back when the banner is hidden after it appeared', () => {
    renderBanner();

    bannerHeight = 0;
    resizeBanner?.();

    expect(document.body.style.paddingBottom).toBe('');
    expect(reservedOnRoot()).toBe('');
  });

  it('follows the banner when its height changes', () => {
    renderBanner();

    bannerHeight = 236;
    resizeBanner?.();

    expect(document.body.style.paddingBottom).toBe('236px');
  });

  it.each(['Accept all', 'Only necessary'])(
    'gives the space back after "%s"',
    (choice) => {
      renderBanner();

      fireEvent.click(screen.getByRole('button', { name: choice }));

      expect(screen.queryByTestId('cookie-banner')).not.toBeInTheDocument();
      expect(document.body.style.paddingBottom).toBe('');
      expect(reservedOnRoot()).toBe('');
    }
  );

  it('reserves no space for a visitor who does not get the banner', () => {
    document.documentElement.dataset.consentRegion = 'other';

    renderBanner();

    expect(document.body.style.paddingBottom).toBe('');
    expect(reservedOnRoot()).toBe('');
    expect(observersCreated).toBe(0);
  });

  it('reserves no space for a visitor who already chose', () => {
    document.cookie = 'cookie_consent=granted; Path=/';

    renderBanner();

    expect(document.body.style.paddingBottom).toBe('');
    expect(reservedOnRoot()).toBe('');
    expect(observersCreated).toBe(0);
  });

  it('reserves nothing while the banner is in its desktop layout', () => {
    phoneLayout = false;

    renderBanner();

    expect(document.body.style.paddingBottom).toBe('');
    expect(reservedOnRoot()).toBe('');
  });

  it('reserves space once the window narrows to the phone layout', () => {
    phoneLayout = false;
    renderBanner();

    phoneLayout = true;
    fireEvent(globalThis as unknown as Window, new Event('resize'));

    expect(document.body.style.paddingBottom).toBe('172px');
    expect(reservedOnRoot()).toBe('172px');
  });

  it('reserves space again when a hidden banner is shown', () => {
    bannerHeight = 0;
    renderBanner();

    bannerHeight = 172;
    resizeBanner?.();

    expect(document.body.style.paddingBottom).toBe('172px');
  });

  it('reserves nothing when a filter makes the banner invisible', () => {
    renderBanner();

    screen.getByTestId('cookie-banner').style.visibility = 'hidden';
    resizeBanner?.();

    expect(document.body.style.paddingBottom).toBe('');
    expect(reservedOnRoot()).toBe('');
  });

  it('stops reacting to window resizes after a choice', () => {
    renderBanner();
    fireEvent.click(screen.getByRole('button', { name: 'Accept all' }));

    fireEvent(globalThis as unknown as Window, new Event('resize'));

    expect(document.body.style.paddingBottom).toBe('');
    expect(reservedOnRoot()).toBe('');
  });
});
