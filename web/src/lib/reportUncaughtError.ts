import { recoverFromChunkError } from './chunkReload';
import { reportClientError } from './reportClientError';

// Uncaught errors reach the same /ops/errors feed as the error boundary, through
// reportClientError and its filters (extension DOM rewrites, stale chunks,
// dropped connections, 4xx answers). What only a page-wide listener sees is
// kept out here: errors with no Error object ("Script error." from another
// origin, the ResizeObserver loop notice), errors from extensions or other
// sites' scripts, rejections that carry no Error, and a file the browser can
// no longer read (the upload form already tells the person; #4560).
const MAX_REPORTS_PER_PAGE_LOAD = 5;
const EXTENSION_URL = /\b[a-z-]*extension:\/\//i;
const STACK_URL = /\b(https?:\/\/[^\s)'"]+)/g;
const BROWSER_NETWORK_MESSAGE = 'A network error occurred.';
const UNREPORTED_NAMES = new Set(['NotReadableError']);

const reportedKeys = new Set<string>();

type UncaughtKind = 'window_error' | 'unhandled_rejection';

function originOf(url: string): string | null {
  try {
    return new URL(url, globalThis.location.href).origin;
  } catch {
    return null;
  }
}

function fromOurOrigin(url: string): boolean {
  const origin = originOf(url);
  if (origin == null) return false;
  return (
    origin === globalThis.location.origin ||
    origin === originOf(import.meta.env.BASE_URL)
  );
}

function stackRunsElsewhere(stack: string | undefined): boolean {
  if (stack == null) return false;
  if (EXTENSION_URL.test(stack)) return true;
  const urls = Array.from(stack.matchAll(STACK_URL), (match) => match[1]);
  return urls.length > 0 && !urls.some(fromOurOrigin);
}

function isBrowserNetworkNoise(error: Error): boolean {
  if (error.stack != null && error.stack !== '') return false;
  return (
    error.name === 'NetworkError' || error.message === BROWSER_NETWORK_MESSAGE
  );
}

function reportUncaught(error: Error, kind: UncaughtKind): void {
  if (UNREPORTED_NAMES.has(error.name)) return;
  if (isBrowserNetworkNoise(error)) return;
  if (stackRunsElsewhere(error.stack)) return;
  const key = `${error.name}: ${error.message}`;
  if (reportedKeys.has(key)) return;
  if (reportedKeys.size >= MAX_REPORTS_PER_PAGE_LOAD) return;
  reportedKeys.add(key);
  reportClientError(error, { uncaught: kind });
}

function onWindowError(event: ErrorEvent): void {
  if (recoverFromChunkError(event.error)) return;
  if (!(event.error instanceof Error)) return;
  if (event.filename !== '' && !fromOurOrigin(event.filename)) return;
  reportUncaught(event.error, 'window_error');
}

function onUnhandledRejection(event: PromiseRejectionEvent): void {
  if (recoverFromChunkError(event.reason)) return;
  if (!(event.reason instanceof Error)) return;
  reportUncaught(event.reason, 'unhandled_rejection');
}

export function installUncaughtErrorReporting(target: Window): () => void {
  target.addEventListener('error', onWindowError);
  target.addEventListener('unhandledrejection', onUnhandledRejection);
  return () => {
    target.removeEventListener('error', onWindowError);
    target.removeEventListener('unhandledrejection', onUnhandledRejection);
  };
}

export function resetUncaughtReportsForTests(): void {
  reportedKeys.clear();
}
