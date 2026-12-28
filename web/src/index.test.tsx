import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import i18n from 'i18next';
import type * as ReactDomClient from 'react-dom/client';
import { act, waitFor } from '@testing-library/react';
import { HELD_FILE_TTL_MS, type RecordStore } from './lib/upload/heldFile';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

const GERMAN_NAMESPACES = readdirSync(
  join(__dirname, 'lib/i18n/locales/de')
).filter((file) => file.endsWith('.json'));

const STALE_CHUNK_ERROR =
  'Failed to fetch dynamically imported module: https://2anki.net/assets/locale-de-Stale123.js';

const RENDER_TIMEOUT = { timeout: 15000 };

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

function holdGermanChunk(): () => void {
  let release: () => void = () => {};
  const arrives = new Promise<void>((resolve) => {
    release = resolve;
  });
  mockGermanChunk(async (importOriginal) => {
    await arrives;
    return importOriginal();
  });
  return release;
}

function rootElement(): HTMLElement {
  return document.getElementById('root') as HTMLElement;
}

const mountedRoots: ReactDomClient.Root[] = [];

function trackCreatedRoots() {
  vi.doMock('react-dom/client', async (importOriginal) => {
    const reactDom = await importOriginal<typeof ReactDomClient>();
    return {
      ...reactDom,
      createRoot: (...args: Parameters<typeof reactDom.createRoot>) => {
        const root = reactDom.createRoot(...args);
        mountedRoots.push(root);
        return root;
      },
    };
  });
}

async function startEntryAt(path: string, beforeStart?: () => Promise<void>) {
  window.history.replaceState({}, '', path);
  vi.resetModules();
  await beforeStart?.();
  Object.assign(i18n, {
    isInitialized: false,
    language: undefined,
    languages: undefined,
    resolvedLanguage: undefined,
  });
  await import('./index');
}

async function expectNothingRenderedYet() {
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(mountedRoots).toEqual([]);
  expect(rootElement().childElementCount).toBe(0);
  expect(i18n.hasResourceBundle('de', 'common')).toBe(false);
}

const unhandled: unknown[] = [];
const recordUnhandled = (reason: unknown) => {
  unhandled.push(reason);
};

describe('app entry', () => {
  beforeAll(() => {
    process.on('unhandledRejection', recordUnhandled);
  });

  beforeEach(() => {
    document.body.innerHTML = '<div id="root"></div>';
    localStorage.clear();
    sessionStorage.clear();
    setNavigatorLanguage('en-US');
    unhandled.length = 0;
    trackCreatedRoots();
  });

  afterEach(() => {
    act(() => {
      for (const root of mountedRoots.splice(0)) {
        root.unmount();
      }
    });
    vi.doUnmock('react-dom/client');
    vi.unstubAllGlobals();
  });

  afterAll(() => {
    process.off('unhandledRejection', recordUnhandled);
  });

  it('renders nothing for a German browser until German has loaded, then German', async () => {
    setNavigatorLanguage('de-DE');
    const releaseGerman = holdGermanChunk();

    await startEntryAt('/');
    await expectNothingRenderedYet();

    releaseGerman();

    await waitFor(
      () => expect(rootElement().textContent).toContain('Stapel drucken'),
      RENDER_TIMEOUT
    );
    expect(mountedRoots).toHaveLength(1);
    expect(rootElement().textContent).not.toContain('Print Decks');
    expect(document.documentElement.lang).toBe('de');
  }, 30000);

  it.each([
    [
      '/answers/convert-notion-to-anki/',
      'h1',
      'So wandelst du Notion in Anki-Karteikarten um',
    ],
    ['/pdf-to-anki/', 'h1', 'Erstelle Anki-Karteikarten aus einem PDF'],
    [
      '/documentation/start-here/upload-a-file',
      'h1',
      'Stattdessen eine Datei hochladen',
    ],
    ['/whats-new', 'h1', 'Was ist neu'],
    ['/login', 'h1', 'Bei 2anki anmelden'],
    ['/convert/notion-toggles-to-anki/', 'a', 'Stapel drucken'],
    ['/upload', 'h1', 'Mach aus deinen Notizen Anki-Karteikarten'],
  ])(
    'renders %s only after the stored German has loaded, in German',
    async (path, selector, german) => {
      localStorage.setItem('2anki-language', 'de');
      const releaseGerman = holdGermanChunk();

      await startEntryAt(path);
      await expectNothingRenderedYet();

      releaseGerman();

      await waitFor(
        () =>
          expect(
            [...rootElement().querySelectorAll(selector)].map(
              (element) => element.textContent
            )
          ).toContain(german),
        RENDER_TIMEOUT
      );
      expect(document.documentElement.lang).toBe('de');
    },
    30000
  );

  describe('on a prerendered page', () => {
    const PAGE = './pages/LandingPage/PdfToAnki';

    beforeEach(() => {
      rootElement().innerHTML = '<h1>Prerendered</h1>';
    });

    afterEach(() => {
      vi.doUnmock(PAGE);
    });

    function holdPageChunk(): () => void {
      let release: () => void = () => {};
      const arrives = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.doMock(PAGE, async () => {
        await arrives;
        return { default: () => <h1>Mounted</h1> };
      });
      return release;
    }

    it('keeps the prerendered page until the page chunk has loaded', async () => {
      const releasePage = holdPageChunk();

      await startEntryAt('/pdf-to-anki/');
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(mountedRoots).toEqual([]);
      expect(rootElement().innerHTML).toBe('<h1>Prerendered</h1>');

      releasePage();

      await waitFor(
        () =>
          expect(rootElement().querySelector('h1')?.textContent).toBe(
            'Mounted'
          ),
        RENDER_TIMEOUT
      );
    }, 30000);

    it('mounts the navigation when the page chunk stalls, then the late page', async () => {
      const releasePage = holdPageChunk();

      await startEntryAt('/pdf-to-anki/');
      await waitFor(
        () => expect(rootElement().textContent).toContain('Print Decks'),
        RENDER_TIMEOUT
      );
      expect(rootElement().querySelector('h1')).toBeNull();

      releasePage();

      await waitFor(
        () =>
          expect(rootElement().querySelector('h1')?.textContent).toBe(
            'Mounted'
          ),
        RENDER_TIMEOUT
      );
    }, 30000);
  });

  it('renders English when the German chunk fails to load', async () => {
    setNavigatorLanguage('de-DE');
    mockGermanChunk(() => Promise.reject(new TypeError(STALE_CHUNK_ERROR)));

    await startEntryAt('/');

    await waitFor(
      () => expect(rootElement().textContent).toContain('Print Decks'),
      RENDER_TIMEOUT
    );
    expect(rootElement().textContent).not.toContain('Stapel drucken');
    expect(i18n.resolvedLanguage).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(unhandled).toEqual([]);
  }, 30000);

  it('deletes a file held for a sign-in past its hour on any page the app starts on', async () => {
    const held: RecordStore[] = [];
    const record = {
      files: [new File(['deck'], 'Biology.apkg')],
      savedAt: Date.now() - HELD_FILE_TTL_MS - 1,
      token: 'tab',
      ownerId: null,
    };

    await startEntryAt('/', async () => {
      const heldFile = await import('./lib/upload/heldFile');
      heldFile.setHeldFileRecordsForTests(() => {
        const records = heldFile.memoryRecords(true);
        void records.put(record);
        held.push(records);
        return records;
      });
    });

    await waitFor(async () => {
      expect(held).toHaveLength(2);
      expect(await Promise.all(held.map((records) => records.get()))).toEqual([
        null,
        null,
      ]);
    }, RENDER_TIMEOUT);
  }, 30000);

  it('does not reload the page for a failed locale chunk but does for a route chunk', async () => {
    await startEntryAt('/');
    await waitFor(
      () => expect(rootElement().textContent).toContain('Print Decks'),
      RENDER_TIMEOUT
    );
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });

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

    expect(reload).toHaveBeenCalled();
  }, 30000);
});
