// @vitest-environment jsdom
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isUploadCancelled, sendUpload } from './sendUpload';

class FakeXhr {
  static last: FakeXhr;
  method = '';
  url = '';
  responseType = '';
  status = 0;
  statusText = '';
  response: Blob | null = null;
  responseURL = '';
  sentBody: unknown = null;
  rawHeaders = '';
  requestHeaders: Record<string, string> = {};
  upload: { onprogress: ((event: unknown) => void) | null } = {
    onprogress: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;

  constructor() {
    FakeXhr.last = this;
  }

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string) {
    this.requestHeaders[name] = value;
  }

  getAllResponseHeaders() {
    return this.rawHeaders;
  }

  send(body: unknown) {
    this.sentBody = body;
  }

  abort() {
    this.onabort?.();
  }

  answer(
    status: number,
    body: string | null,
    rawHeaders = '',
    responseURL = new URL('/api/upload/file', globalThis.location.origin).href
  ) {
    this.status = status;
    this.response =
      body == null ? null : (new NodeBlob([body]) as unknown as Blob);
    this.rawHeaders = rawHeaders;
    this.responseURL = responseURL;
    this.onload?.();
  }
}

function formWithFile(): FormData {
  const body = new FormData();
  body.append('pakker', new File(['notes'], 'notes.md'));
  return body;
}

beforeEach(() => {
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sendUpload', () => {
  it('posts the form with the given headers', () => {
    const body = formWithFile();

    void sendUpload('/api/upload/file', {
      headers: { 'X-Pass-Token': 'pass-1' },
      body,
    });

    expect(FakeXhr.last.method).toBe('POST');
    expect(FakeXhr.last.url).toBe('/api/upload/file');
    expect(FakeXhr.last.requestHeaders).toEqual({ 'X-Pass-Token': 'pass-1' });
    expect(FakeXhr.last.sentBody).toBe(body);
  });

  it('reports the bytes sent as they leave', () => {
    const onProgress = vi.fn();
    void sendUpload('/api/upload/file', {
      headers: {},
      body: formWithFile(),
      onProgress,
    });

    FakeXhr.last.upload.onprogress?.({
      lengthComputable: true,
      loaded: 300,
      total: 1200,
    });
    FakeXhr.last.upload.onprogress?.({
      lengthComputable: false,
      loaded: 600,
      total: 0,
    });

    expect(onProgress.mock.calls).toEqual([
      [{ sentBytes: 300, totalBytes: 1200 }],
    ]);
  });

  it('resolves with the status, headers and body of the answer', async () => {
    const sent = sendUpload('/api/upload/file', {
      headers: {},
      body: formWithFile(),
    });

    FakeXhr.last.answer(
      200,
      'deck bytes',
      'content-type: application/apkg\r\nfile-name: Biology.apkg\r\n'
    );
    const response = await sent;

    expect(response.status).toBe(200);
    expect(response.headers.get('File-Name')).toBe('Biology.apkg');
    expect(await response.text()).toBe('deck bytes');
    expect(response.redirected).toBe(false);
  });

  it('passes a refusal through as a response, not an error', async () => {
    const sent = sendUpload('/api/upload/file', {
      headers: {},
      body: formWithFile(),
    });

    FakeXhr.last.answer(400, '{"code":"upload_incomplete"}');
    const response = await sent;

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: 'upload_incomplete' });
  });

  it('says where a redirected upload landed', async () => {
    const sent = sendUpload('/api/upload/file', {
      headers: {},
      body: formWithFile(),
    });

    FakeXhr.last.answer(
      200,
      '<html></html>',
      '',
      new URL('/limit?kind=monthly', globalThis.location.origin).href
    );
    const response = await sent;

    expect(response.redirected).toBe(true);
    expect(new URL(response.url).pathname).toBe('/limit');
    expect(new URL(response.url).search).toBe('?kind=monthly');
  });

  it('answers a status that carries no body', async () => {
    const sent = sendUpload('/api/upload/file', {
      headers: {},
      body: formWithFile(),
    });

    FakeXhr.last.answer(204, '');

    expect((await sent).status).toBe(204);
  });

  it('rejects like a dropped connection when the answer has no usable status', async () => {
    const sent = sendUpload('/api/upload/file', {
      headers: {},
      body: formWithFile(),
    });

    FakeXhr.last.answer(0, null);

    await expect(sent).rejects.toBeInstanceOf(TypeError);
  });

  it('rejects, not hangs, when the answer cannot be read', async () => {
    const sent = sendUpload('/api/upload/file', {
      headers: {},
      body: formWithFile(),
    });

    FakeXhr.last.answer(200, 'deck', '', 'http://[not a url');

    await expect(sent).rejects.toBeInstanceOf(TypeError);
  });

  it('rejects a dropped connection the way fetch does', async () => {
    const sent = sendUpload('/api/upload/file', {
      headers: {},
      body: formWithFile(),
    });

    FakeXhr.last.onerror?.();

    await expect(sent).rejects.toBeInstanceOf(TypeError);
    await expect(sent).rejects.toSatisfy(
      (error: unknown) => !isUploadCancelled(error)
    );
  });

  it('stops the request and rejects as cancelled when the signal aborts', async () => {
    const abort = new AbortController();
    const sent = sendUpload('/api/upload/file', {
      headers: {},
      body: formWithFile(),
      signal: abort.signal,
    });

    abort.abort();

    await expect(sent).rejects.toSatisfy(isUploadCancelled);
  });

  it('sends nothing when the signal was already aborted', async () => {
    const abort = new AbortController();
    abort.abort();
    const before = FakeXhr.last;

    const sent = sendUpload('/api/upload/file', {
      headers: {},
      body: formWithFile(),
      signal: abort.signal,
    });

    await expect(sent).rejects.toSatisfy(isUploadCancelled);
    expect(FakeXhr.last).toBe(before);
  });
});
