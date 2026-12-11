const URL_IN_MESSAGE = /https?:\/\/\S+/;
const LOCALE_CHUNK_URL = /\/locale-[a-z]{2}-[^/]*\.js/;

let localeLoadsInFlight = 0;

export function trackLocaleLoad<T>(load: () => Promise<T>): Promise<T> {
  localeLoadsInFlight += 1;
  return load().finally(() => {
    localeLoadsInFlight -= 1;
  });
}

export function isLocaleChunkFailure(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const url = URL_IN_MESSAGE.exec(error.message)?.[0];
  if (url == null) {
    return localeLoadsInFlight > 0;
  }
  return LOCALE_CHUNK_URL.test(url);
}
