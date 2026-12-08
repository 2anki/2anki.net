export interface UploadByteProgress {
  sentBytes: number;
  totalBytes: number;
}

export interface SendUploadInit {
  headers: Record<string, string>;
  body: FormData;
  signal?: AbortSignal;
  onProgress?: (progress: UploadByteProgress) => void;
}

const BODILESS_STATUSES = new Set([204, 205, 304]);

function readResponseHeaders(xhr: XMLHttpRequest): Headers {
  const headers = new Headers();
  for (const line of xhr
    .getAllResponseHeaders()
    .trim()
    .split(/[\r\n]+/)) {
    const separator = line.indexOf(':');
    if (separator <= 0) continue;
    try {
      headers.append(
        line.slice(0, separator).trim(),
        line.slice(separator + 1).trim()
      );
    } catch {
      continue;
    }
  }
  return headers;
}

function landedElsewhere(requestUrl: string, responseUrl: string): boolean {
  if (responseUrl === '') return false;
  const origin = globalThis.location.origin;
  return new URL(responseUrl, origin).href !== new URL(requestUrl, origin).href;
}

function toResponse(xhr: XMLHttpRequest, requestUrl: string): Response {
  const body = BODILESS_STATUSES.has(xhr.status)
    ? null
    : (xhr.response as Blob | null);
  const response = new Response(body, {
    status: xhr.status,
    statusText: xhr.statusText,
    headers: readResponseHeaders(xhr),
  });
  const redirected = landedElsewhere(requestUrl, xhr.responseURL);
  Object.defineProperty(response, 'url', {
    value: xhr.responseURL === '' ? requestUrl : xhr.responseURL,
  });
  Object.defineProperty(response, 'redirected', { value: redirected });
  return response;
}

// fetch cannot report how much of a request body has left the browser, so the
// upload goes out over XMLHttpRequest and comes back shaped as a fetch
// Response. A dropped connection rejects with the TypeError fetch would throw.
export function sendUpload(
  url: string,
  init: SendUploadInit
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const cancelled = () =>
      new DOMException('The upload was cancelled', 'AbortError');
    if (init.signal?.aborted) {
      reject(cancelled());
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.responseType = 'blob';
    for (const [name, value] of Object.entries(init.headers)) {
      xhr.setRequestHeader(name, value);
    }
    const stopOnSignal = () => xhr.abort();
    init.signal?.addEventListener('abort', stopOnSignal);
    const settle = () =>
      init.signal?.removeEventListener('abort', stopOnSignal);
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      init.onProgress?.({ sentBytes: event.loaded, totalBytes: event.total });
    };
    xhr.onload = () => {
      settle();
      if (xhr.status < 200 || xhr.status > 599) {
        reject(new TypeError('Failed to fetch'));
        return;
      }
      try {
        resolve(toResponse(xhr, url));
      } catch {
        reject(new TypeError('Failed to fetch'));
      }
    };
    xhr.onerror = () => {
      settle();
      reject(new TypeError('Failed to fetch'));
    };
    xhr.ontimeout = xhr.onerror;
    xhr.onabort = () => {
      settle();
      reject(cancelled());
    };
    xhr.send(init.body);
  });
}

export function isUploadCancelled(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}
