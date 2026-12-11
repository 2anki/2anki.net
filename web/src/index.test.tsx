import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import i18n from 'i18next';
import type * as ReactDomClient from 'react-dom/client';
import { waitFor } from '@testing-library/react';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const GERMAN_NAMESPACES = readdirSync(
  join(__dirname, 'lib/i18n/locales/de')
).filter((file) => file.endsWith('.json'));

const STALE_CHUNK_ERROR =
  'Failed to fetch dynamically imported module: https://2anki.net/assets/locale-de-Stale123.js';

function setNavigatorLanguage(language: string) {
  Object.defineProperty(window.navigator, 'language', {
    value: language,
    configurable: true,
  });
  Object.defineProperty(window.navigator, 'languages', {
    value: [language],
    configurable: true,
  });
}

function mockGermanChunk(
  load: (importOriginal: () => Promise<unknown>) => Promise<unknown>
) {
  for (const file of GERMAN_NAMESPACES) {
    vi.doMock(`./lib/i18n/locales/de/${file}`, load);
  }
}

function rootElement(): HTMLElement {
  return document.getElementById('root') as HTMLElement;
}

async function startEntry() {
  vi.resetModules();
  Object.assign(i18n, {
    isInitialized: false,
    language: undefined,
    languages: undefined,
    resolvedLanguage: undefined,
  });
  await import('./index');
}

const unhandled: unknown[] = [];
const recordUnhandled = (event: PromiseRejectionEvent) => {
  unhandled.push(event.reason);
};

describe('app entry with a German browser', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="root"></div>';
    localStorage.clear();
    setNavigatorLanguage('de-DE');
    unhandled.length = 0;
    window.addEventListener('unhandledrejection', recordUnhandled);
  });

  afterAll(() => {
    window.removeEventListener('unhandledrejection', recordUnhandled);
    vi.unstubAllGlobals();
  });

  it('renders nothing until German has loaded, then renders German', async () => {
    let releaseGerman: () => void = () => {};
    const germanArrives = new Promise<void>((resolve) => {
      releaseGerman = resolve;
    });
    mockGermanChunk(async (importOriginal) => {
      await germanArrives;
      return importOriginal();
    });
    const rootsCreated: Element[] = [];
    vi.doMock('react-dom/client', async (importOriginal) => {
      const reactDom = await importOriginal<typeof ReactDomClient>();
      return {
        ...reactDom,
        createRoot: (...args: Parameters<typeof reactDom.createRoot>) => {
          rootsCreated.push(args[0] as Element);
          return reactDom.createRoot(...args);
        },
      };
    });

    await startEntry();
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(rootsCreated).toEqual([]);
    expect(rootElement().childElementCount).toBe(0);
    expect(i18n.hasResourceBundle('de', 'common')).toBe(false);

    releaseGerman();

    await waitFor(
      () => expect(rootElement().textContent).toContain('Stapel drucken'),
      { timeout: 15000 }
    );
    vi.doUnmock('react-dom/client');
    expect(rootsCreated).toEqual([rootElement()]);
    expect(rootElement().textContent).not.toContain('Print Decks');
    expect(document.documentElement.lang).toBe('de');
  }, 30000);

  it('renders English when the German chunk fails to load', async () => {
    mockGermanChunk(() => Promise.reject(new TypeError(STALE_CHUNK_ERROR)));

    await startEntry();

    await waitFor(
      () => expect(rootElement().textContent).toContain('Print Decks'),
      { timeout: 15000 }
    );
    expect(rootElement().textContent).not.toContain('Stapel drucken');
    expect(i18n.resolvedLanguage).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(unhandled).toEqual([]);
  }, 30000);

  it('does not reload the page for a failed locale chunk but does for a route chunk', async () => {
    mockGermanChunk(async (importOriginal) => importOriginal());
    await startEntry();
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    sessionStorage.clear();

    const localeFailure = new Event('vite:preloadError', { cancelable: true });
    Object.assign(localeFailure, { payload: new TypeError(STALE_CHUNK_ERROR) });
    window.dispatchEvent(localeFailure);

    expect(localeFailure.defaultPrevented).toBe(true);
    expect(reload).not.toHaveBeenCalled();

    const routeFailure = new Event('vite:preloadError', { cancelable: true });
    Object.assign(routeFailure, {
      payload: new TypeError(
        'Failed to fetch dynamically imported module: https://2anki.net/assets/PricingPage-Ab12Cd34.js'
      ),
    });
    window.dispatchEvent(routeFailure);

    expect(reload).toHaveBeenCalledOnce();
  });
});
