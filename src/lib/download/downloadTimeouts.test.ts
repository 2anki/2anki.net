import { storedDownloadDeadlineMs } from './downloadTimeouts';

describe('storedDownloadDeadlineMs', () => {
  it('gives a larger file a longer deadline on top of a base minute', () => {
    const small = storedDownloadDeadlineMs(0);
    const large = storedDownloadDeadlineMs(500 * 1024 * 1024);

    expect(small).toBe(60_000);
    expect(large).toBe(60_000 + (500 * 1024 * 1024 * 1000) / (16 * 1024));
  });
});
