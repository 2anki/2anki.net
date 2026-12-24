import { vi } from 'vitest';

import { runWithinRssHeadroom, type RssWatchDeps } from './rssHeadroomWatch';

const MB = 1024 * 1024;

function fakeWatch(startRss: number) {
  let rss = startRss;
  let tick: (() => void) | null = null;
  const kills: string[] = [];
  const deps: RssWatchDeps = {
    readRss: () => rss,
    every: (_ms, onTick) => {
      tick = onTick;
      return () => {
        tick = null;
      };
    },
    killSelf: () => kills.push('SIGKILL'),
  };
  return {
    deps,
    kills,
    setRss: (bytes: number) => {
      rss = bytes;
    },
    tick: () => tick?.(),
    watching: () => tick != null,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('runWithinRssHeadroom', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('kills its own process once the resident set grows past the headroom', () => {
    const watch = fakeWatch(200 * MB);
    const work = deferred<string>();
    void runWithinRssHeadroom(() => work.promise, 64 * MB, watch.deps);

    watch.setRss(264 * MB + 1);
    watch.tick();

    expect(watch.kills).toEqual(['SIGKILL']);
    expect(console.warn).toHaveBeenCalledWith(
      '[conversion-child] task passed its memory headroom',
      { headroom_mb: 64, rss_mb: 264, start_rss_mb: 200 }
    );
  });

  it('lets the work finish while the resident set stays within the headroom', async () => {
    const watch = fakeWatch(200 * MB);
    const work = deferred<string>();
    const run = runWithinRssHeadroom(() => work.promise, 64 * MB, watch.deps);

    watch.setRss(264 * MB);
    watch.tick();
    work.resolve('<p>done</p>');

    await expect(run).resolves.toBe('<p>done</p>');
    expect(watch.kills).toEqual([]);
  });

  it('stops watching once the work has finished', async () => {
    const watch = fakeWatch(200 * MB);

    await runWithinRssHeadroom(
      () => Promise.resolve('done'),
      64 * MB,
      watch.deps
    );

    expect(watch.watching()).toBe(false);
  });

  it('stops watching once the work has failed and passes the failure on', async () => {
    const watch = fakeWatch(200 * MB);
    const failure = new Error('docx_parse_failed');

    await expect(
      runWithinRssHeadroom(() => Promise.reject(failure), 64 * MB, watch.deps)
    ).rejects.toBe(failure);
    expect(watch.watching()).toBe(false);
  });
});
