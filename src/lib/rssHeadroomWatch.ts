const MB = 1024 * 1024;
const RSS_WATCH_POLL_MS = 20;

export interface RssWatchDeps {
  readRss: () => number;
  every: (ms: number, onTick: () => void) => () => void;
  killSelf: () => void;
}

const processRssWatch: RssWatchDeps = {
  readRss: () => process.memoryUsage.rss(),
  every: (ms, onTick) => {
    const timer = setInterval(onTick, ms);
    timer.unref();
    return () => clearInterval(timer);
  },
  killSelf: () => process.kill(process.pid, 'SIGKILL'),
};

export async function runWithinRssHeadroom<T>(
  work: () => Promise<T>,
  headroomBytes: number,
  deps: RssWatchDeps = processRssWatch
): Promise<T> {
  const startRss = deps.readRss();
  const stopWatching = deps.every(RSS_WATCH_POLL_MS, () => {
    const rss = deps.readRss();
    if (rss - startRss <= headroomBytes) return;
    console.warn('[conversion-child] task passed its memory headroom', {
      headroom_mb: Math.round(headroomBytes / MB),
      rss_mb: Math.round(rss / MB),
      start_rss_mb: Math.round(startRss / MB),
    });
    deps.killSelf();
  });
  try {
    return await work();
  } finally {
    stopWatching();
  }
}
