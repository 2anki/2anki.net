import type { SendUploadInit } from '../sendUpload';

// The form's tests answer the upload by stubbing fetch; this stand-in routes
// the upload there so they keep stubbing one thing.
export function sendUpload(
  url: string,
  init: SendUploadInit
): Promise<Response> {
  return globalThis.fetch(url, {
    method: 'post',
    headers: init.headers,
    body: init.body,
  });
}

export function isUploadCancelled(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}
