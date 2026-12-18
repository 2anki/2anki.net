// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
});

function sentReports(): Array<Record<string, unknown>> {
  const calls = fetchSpy.mock.calls as unknown as Array<[string, RequestInit]>;
  return calls
    .filter(([url]) => url === '/api/events/errors')
    .map(([, init]) => JSON.parse(init.body as string));
}

function stacklessNetworkError(): Error {
  const error = new Error('A network error occurred.');
  error.name = 'NetworkError';
  Object.defineProperty(error, 'stack', { value: '' });
  return error;
}

function throwInWindow(error: Error, filename: string) {
  window.dispatchEvent(
    new ErrorEvent('error', { error, message: error.message, filename })
  );
}

it('skips a stack-less NetworkError window error event with no filename', () => {
  throwInWindow(stacklessNetworkError(), '');

  expect(sentReports()).toEqual([]);
});

it('skips a stack-less NetworkError window error event from our own script', () => {
  throwInWindow(
    stacklessNetworkError(),
    `${window.location.origin}/assets/index-abc123.js`
  );

  expect(sentReports()).toEqual([]);
});
