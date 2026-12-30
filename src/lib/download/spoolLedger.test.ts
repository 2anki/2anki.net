import { vi } from 'vitest';

import { storedDownloadDeadlineMs } from './downloadTimeouts';
import { hasOpenDownload, openDownload, openDownloads } from './spoolLedger';

describe('spoolLedger', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts an open download and its file until it closes, once however often it closes', () => {
    const close = openDownload('7', 'selection-7-a-2.zip', 25);

    expect(close).not.toBeNull();
    expect(hasOpenDownload('7')).toBe(true);
    expect(hasOpenDownload('8')).toBe(false);
    expect(openDownloads()).toEqual({
      names: new Set(['selection-7-a-2.zip']),
      bytes: 25,
    });
    close?.();
    close?.();
    expect(hasOpenDownload('7')).toBe(false);
    expect(openDownloads()).toEqual({ names: new Set(), bytes: 0 });
  });

  it('refuses a second open download for the same user only', () => {
    const first = openDownload('7', 'selection-7-a-2.zip', 25);
    const second = openDownload('7', 'selection-7-b-2.zip', 25);
    const other = openDownload('8', 'selection-8-c-2.zip', 5);

    expect(second).toBeNull();
    expect(other).not.toBeNull();
    expect(openDownloads()).toEqual({
      names: new Set(['selection-7-a-2.zip', 'selection-8-c-2.zip']),
      bytes: 30,
    });
    first?.();
    other?.();
  });

  it('forgets a download nobody closed once it outlives twice its deadline', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
    openDownload('7', 'selection-7-a-2.zip', 25);

    vi.setSystemTime(Date.now() + 2 * storedDownloadDeadlineMs(25) - 1);
    expect(hasOpenDownload('7')).toBe(true);
    vi.setSystemTime(Date.now() + 2);

    expect(hasOpenDownload('7')).toBe(false);
    expect(openDownloads()).toEqual({ names: new Set(), bytes: 0 });
    expect(openDownload('7', 'selection-7-a-2.zip', 25)).not.toBeNull();
  });
});
