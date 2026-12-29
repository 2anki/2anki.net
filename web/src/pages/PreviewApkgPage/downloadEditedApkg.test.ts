// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadEditedApkg } from './downloadEditedApkg';

function stubDownload(contentDisposition: string | null) {
  const headers = new Headers();
  if (contentDisposition != null) {
    headers.set('Content-Disposition', contentDisposition);
  }
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(new Uint8Array([1]), { headers }))
  );
}

describe('downloadEditedApkg', () => {
  const savedNames: string[] = [];

  beforeEach(() => {
    savedNames.length = 0;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      savedNames.push(this.download);
    });
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:edited'),
      revokeObjectURL: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('carries the HTTP status, so an expired upload is not reported as a crash', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'Upload not found.' }), {
          status: 404,
        })
      )
    );

    await expect(downloadEditedApkg('1-2-3.apkg', [])).rejects.toMatchObject({
      message: 'Upload not found.',
      status: 404,
    });
  });

  it('saves a non-Latin name from filename*, not the underscored ASCII fallback', async () => {
    stubDownload(
      'attachment; filename="1-2-___ __ _Q_; A__B-edited.apkg"; filename*=UTF-8\'\'1-2-%E6%97%A5%E6%9C%AC%E8%AA%9E%20%F0%9F%83%8F%20%22Q%22%3B%20A%0D%0AB-edited.apkg'
    );

    await downloadEditedApkg('key.apkg', []);

    expect(savedNames).toEqual(['1-2-日本語 🃏 "Q"; A\r\nB-edited.apkg']);
  });

  it('keeps an apostrophe and the .apkg extension in the saved name', async () => {
    stubDownload(
      "attachment; filename=\"1-2-Gray's Anatomy-edited.apkg\"; filename*=UTF-8''1-2-Gray%27s%20Anatomy-edited.apkg"
    );

    await downloadEditedApkg('key.apkg', []);

    expect(savedNames).toEqual(["1-2-Gray's Anatomy-edited.apkg"]);
  });

  it('saves a plain ASCII name unchanged', async () => {
    stubDownload(
      'attachment; filename="1-2-3-edited.apkg"; filename*=UTF-8\'\'1-2-3-edited.apkg'
    );

    await downloadEditedApkg('key.apkg', []);

    expect(savedNames).toEqual(['1-2-3-edited.apkg']);
  });

  it('uses the quoted filename when the header has no filename*', async () => {
    stubDownload('attachment; filename="Gray\'s; Notes-edited.apkg"');

    await downloadEditedApkg('key.apkg', []);

    expect(savedNames).toEqual(["Gray's; Notes-edited.apkg"]);
  });

  it('uses the quoted filename when filename* does not decode', async () => {
    stubDownload(
      'attachment; filename="deck-edited.apkg"; filename*=UTF-8\'\'%E6%97-edited.apkg'
    );

    await downloadEditedApkg('key.apkg', []);

    expect(savedNames).toEqual(['deck-edited.apkg']);
  });

  it('names the file after the key when the header is missing', async () => {
    stubDownload(null);

    await downloadEditedApkg('1-2-3.apkg', []);

    expect(savedNames).toEqual(['1-2-3-edited.apkg']);
  });
});

describe('downloadEditedApkg refused edits', () => {
  const clicks = vi.fn();

  function stubPacked(applied: number, refused: number) {
    const headers = new Headers({
      'X-Edits-Applied': String(applied),
      'X-Edits-Refused': String(refused),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(new Uint8Array([1]), { headers }))
    );
  }

  beforeEach(() => {
    clicks.mockReset();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(clicks);
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:edited'),
      revokeObjectURL: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('saves the file and reports no refusals when every edit applied', async () => {
    stubPacked(2, 0);

    await expect(downloadEditedApkg('key.apkg', [])).resolves.toEqual({
      saved: true,
      refused: 0,
    });
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it('saves the file and reports how many edits were refused when some applied', async () => {
    stubPacked(1, 2);

    await expect(downloadEditedApkg('key.apkg', [])).resolves.toEqual({
      saved: true,
      refused: 2,
    });
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it('saves nothing when every edit was refused', async () => {
    stubPacked(0, 3);

    await expect(downloadEditedApkg('key.apkg', [])).resolves.toEqual({
      saved: false,
      refused: 3,
    });
    expect(clicks).not.toHaveBeenCalled();
  });

  it('saves the file when the response names no counts', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(new Uint8Array([1])))
    );

    await expect(downloadEditedApkg('key.apkg', [])).resolves.toEqual({
      saved: true,
      refused: 0,
    });
    expect(clicks).toHaveBeenCalledTimes(1);
  });
});
