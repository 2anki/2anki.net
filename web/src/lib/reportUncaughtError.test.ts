// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  installUncaughtErrorReporting,
  resetUncaughtReportsForTests,
} from './reportUncaughtError';

const fetchSpy = vi.fn(() =>
  Promise.resolve(new Response(null, { status: 202 }))
);

let uninstall: () => void = () => {};

beforeEach(() => {
  resetUncaughtReportsForTests();
  vi.stubGlobal('fetch', fetchSpy);
  fetchSpy.mockClear();
  sessionStorage.setItem('2anki:chunkReload:lastAt', String(Date.now()));
  uninstall = installUncaughtErrorReporting(window);
});

afterEach(() => {
  uninstall();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function sentReports(): Array<Record<string, unknown>> {
  const calls = fetchSpy.mock.calls as unknown as Array<[string, RequestInit]>;
  return calls
    .filter(([url]) => url === '/api/events/errors')
    .map(([, init]) => JSON.parse(init.body as string));
}

function ourScript() {
  return `${window.location.origin}/assets/index-abc123.js`;
}

function throwInWindow(error: unknown, filename = ourScript()) {
  window.dispatchEvent(
    new ErrorEvent('error', {
      error,
      message: error instanceof Error ? error.message : 'Script error.',
      filename,
    })
  );
}

function rejectUnhandled(reason: unknown) {
  const event = new Event('unhandledrejection');
  Object.defineProperty(event, 'reason', { value: reason });
  window.dispatchEvent(event);
}

function withStack(error: Error, stack: string): Error {
  Object.defineProperty(error, 'stack', { value: stack });
  return error;
}

describe('uncaught window errors', () => {
  it('reports an error thrown from our own script', () => {
    throwInWindow(
      new TypeError("Cannot read properties of undefined (reading 'id')")
    );

    expect(sentReports()).toEqual([
      expect.objectContaining({
        message: "Cannot read properties of undefined (reading 'id')",
        source: 'web',
        context: expect.objectContaining({ uncaught: 'window_error' }),
      }),
    ]);
  });

  it('skips a cross-origin "Script error." that carries no error', () => {
    throwInWindow(null, '');

    expect(sentReports()).toEqual([]);
  });

  it('skips the ResizeObserver loop notice, which carries no error', () => {
    window.dispatchEvent(
      new ErrorEvent('error', {
        message:
          'ResizeObserver loop completed with undelivered notifications.',
      })
    );

    expect(sentReports()).toEqual([]);
  });

  it.each([
    'chrome-extension://abcdefghijklmnop/content.js',
    'moz-extension://1234-5678/content.js',
    'safari-web-extension://1234/content.js',
    'https://www.googletagmanager.com/gtag/js?id=G-XXXX',
  ])('skips an error thrown from %s', (filename) => {
    throwInWindow(new Error('boom'), filename);

    expect(sentReports()).toEqual([]);
  });

  it('skips an error whose stack runs only through another site', () => {
    throwInWindow(
      withStack(
        new Error('hj is not ready'),
        'Error: hj is not ready\n    at n (https://static.hotjar.com/c/hotjar-1.js:1:2)'
      ),
      ''
    );

    expect(sentReports()).toEqual([]);
  });

  it('skips an error raised inside an extension even when it surfaces on our page', () => {
    throwInWindow(
      withStack(
        new Error('Extension context invalidated.'),
        'Error: Extension context invalidated.\n    at chrome-extension://abc/content.js:1:2'
      )
    );

    expect(sentReports()).toEqual([]);
  });
});

describe('scripts served from the asset host', () => {
  const ASSET_HOST = 'https://2anki-assets.fra1.cdn.digitaloceanspaces.com';
  const assetScript = `${ASSET_HOST}/assets/index-abc123.js`;

  beforeEach(() => {
    vi.stubEnv('BASE_URL', `${ASSET_HOST}/`);
  });

  it('reports a window error thrown from a script on the asset host', () => {
    throwInWindow(new Error('deck list failed'), assetScript);

    expect(sentReports()).toEqual([
      expect.objectContaining({
        message: 'deck list failed',
        context: expect.objectContaining({ uncaught: 'window_error' }),
      }),
    ]);
  });

  it('reports a rejection whose stack runs only through the asset host', () => {
    rejectUnhandled(
      withStack(
        new Error('preview failed'),
        `Error: preview failed\n    at load (${assetScript}:1:2)\n    at ${ASSET_HOST}/assets/vendor-9f.js:3:4`
      )
    );

    expect(sentReports()).toEqual([
      expect.objectContaining({
        message: 'preview failed',
        context: expect.objectContaining({ uncaught: 'unhandled_rejection' }),
      }),
    ]);
  });

  it('still skips a window error from another site', () => {
    throwInWindow(
      new Error('boom'),
      'https://www.googletagmanager.com/gtag/js?id=G-XXXX'
    );

    expect(sentReports()).toEqual([]);
  });

  it('still skips a rejection whose stack runs only through another site', () => {
    rejectUnhandled(
      withStack(
        new Error('hj is not ready'),
        'Error: hj is not ready\n    at n (https://static.hotjar.com/c/hotjar-1.js:1:2)'
      )
    );

    expect(sentReports()).toEqual([]);
  });
});

describe('unhandled promise rejections', () => {
  it('reports a rejection with an error from our own code', () => {
    rejectUnhandled(
      withStack(
        new Error('deck id missing'),
        `Error: deck id missing\n    at load (${ourScript()}:1:2)`
      )
    );

    expect(sentReports()).toEqual([
      expect.objectContaining({
        message: 'deck id missing',
        context: expect.objectContaining({ uncaught: 'unhandled_rejection' }),
      }),
    ]);
  });

  it.each([
    ['a string', 'Object Not Found Matching Id:3, MethodName:update'],
    ['undefined', undefined],
    ['a plain object', { code: 1 }],
  ])(
    'skips a rejection with %s, which says nothing we can act on',
    (_label, reason) => {
      rejectUnhandled(reason);

      expect(sentReports()).toEqual([]);
    }
  );
});

describe('browser network errors with no stack', () => {
  function networkError(): Error {
    const error = new Error('A network error occurred.');
    error.name = 'NetworkError';
    return error;
  }

  function stacklessNetworkError(): Error {
    const error = networkError();
    Object.defineProperty(error, 'stack', { value: '' });
    return error;
  }

  it('skips a stack-less NetworkError rejection', () => {
    rejectUnhandled(stacklessNetworkError());

    expect(sentReports()).toEqual([]);
  });

  it('skips a stack-less rejection with the browser network message', () => {
    const error = new Error('A network error occurred.');
    Object.defineProperty(error, 'stack', { value: undefined });
    rejectUnhandled(error);

    expect(sentReports()).toEqual([]);
  });

  it('still reports a NetworkError whose stack runs through our code', () => {
    rejectUnhandled(
      withStack(
        networkError(),
        `NetworkError: A network error occurred.\n    at load (${ourScript()}:1:2)`
      )
    );

    expect(sentReports()).toEqual([
      expect.objectContaining({ message: 'A network error occurred.' }),
    ]);
  });

  it('still reports a stack-less error with another message', () => {
    const error = new Error('deck id missing');
    Object.defineProperty(error, 'stack', { value: '' });
    rejectUnhandled(error);

    expect(sentReports()).toEqual([
      expect.objectContaining({ message: 'deck id missing' }),
    ]);
  });
});

describe('the noise earlier changes stopped reporting stays out', () => {
  function tagged(message: string, status: number, method = 'POST') {
    return Object.assign(new Error(message), { status, method });
  }

  it.each([
    [
      'an extension rewriting the page under React',
      Object.assign(new Error("Failed to execute 'removeChild' on 'Node'"), {
        name: 'NotFoundError',
      }),
    ],
    [
      'a stale chunk after a deploy',
      new TypeError(
        'Failed to fetch dynamically imported module: /assets/a.js'
      ),
    ],
    [
      'a stale stylesheet after a deploy',
      new Error('Unable to preload CSS for /assets/a.css'),
    ],
    ['a dropped connection', new TypeError('Failed to fetch')],
    ['a dropped connection in Safari', new TypeError('Load failed')],
    [
      'a cancelled request',
      Object.assign(new Error('The operation was aborted.'), {
        name: 'AbortError',
      }),
    ],
    ['an expected 4xx answer', tagged('Request failed', 409)],
    ['a gateway blip on a GET', tagged('Bad gateway', 502, 'GET')],
    [
      'a file the browser can no longer read',
      Object.assign(new Error('The requested file could not be read'), {
        name: 'NotReadableError',
      }),
    ],
  ])('skips %s', (_label, error) => {
    throwInWindow(error);
    rejectUnhandled(error);

    expect(sentReports()).toEqual([]);
  });
});

describe('stale chunks', () => {
  it.each([
    ['a window error', (error: Error) => throwInWindow(error)],
    ['an unhandled rejection', (error: Error) => rejectUnhandled(error)],
  ])('still reloads once from %s and reports nothing', (_label, raise) => {
    const reload = vi.fn();
    vi.stubGlobal('location', {
      reload,
      origin: window.location.origin,
      href: window.location.href,
    });
    sessionStorage.clear();

    raise(new TypeError('Failed to fetch dynamically imported module: /a.js'));

    expect(reload).toHaveBeenCalledOnce();
    expect(sentReports()).toEqual([]);
  });
});

describe('volume', () => {
  it('sends the same error once per page load', () => {
    for (let i = 0; i < 4; i += 1) {
      throwInWindow(new Error('same failure'));
    }

    expect(sentReports()).toHaveLength(1);
  });

  it('sends at most five different errors per page load', () => {
    for (let i = 0; i < 8; i += 1) {
      throwInWindow(new Error(`failure ${i}`));
    }

    expect(sentReports()).toHaveLength(5);
  });

  it('stops listening once removed', () => {
    uninstall();

    rejectUnhandled(new Error('after removal'));

    expect(sentReports()).toEqual([]);
  });
});
