import {
  formatMemoryUsageLine,
  MEMORY_USAGE_LOG_INTERVAL_MS,
  scheduleMemoryUsageLog,
} from './scheduleMemoryUsageLog';

const MB = 1024 * 1024;

const memory = {
  rss: 1200 * MB,
  heapTotal: 300 * MB,
  heapUsed: 250 * MB,
  external: 700 * MB,
  arrayBuffers: 650 * MB,
};

describe('formatMemoryUsageLine', () => {
  it('breaks memory out in megabytes with the pool state', () => {
    expect(
      formatMemoryUsageLine(memory, {
        queueSize: 2,
        threads: 4,
        utilization: 0.5,
      })
    ).toBe(
      '[memory] rss_mb=1200 heap_total_mb=300 heap_used_mb=250 external_mb=700 array_buffers_mb=650 pool_threads=4 pool_queue=2 pool_utilization=0.5'
    );
  });

  it('adds the summed worker heap when it was sampled', () => {
    expect(formatMemoryUsageLine(memory, null, 900 * MB)).toBe(
      '[memory] rss_mb=1200 heap_total_mb=300 heap_used_mb=250 external_mb=700 array_buffers_mb=650 worker_heap_used_mb=900'
    );
  });

  it('omits the pool fields before the pool exists', () => {
    expect(formatMemoryUsageLine(memory, null)).toBe(
      '[memory] rss_mb=1200 heap_total_mb=300 heap_used_mb=250 external_mb=700 array_buffers_mb=650'
    );
  });

  it('adds the child-process count and summed RSS when the pool reports them', () => {
    expect(
      formatMemoryUsageLine(memory, {
        queueSize: 1,
        threads: 2,
        utilization: 0.5,
        children: 2,
        childrenRssMb: 820,
      })
    ).toBe(
      '[memory] rss_mb=1200 heap_total_mb=300 heap_used_mb=250 external_mb=700 array_buffers_mb=650 pool_threads=2 pool_queue=1 pool_utilization=0.5 pool_children=2 children_rss_mb=820'
    );
  });

  it('adds the background-lane split so a stalled lane shows in the log', () => {
    expect(
      formatMemoryUsageLine(memory, {
        queueSize: 5,
        threads: 4,
        utilization: 1,
        busyBackground: 3,
        queuedInteractive: 2,
      })
    ).toBe(
      '[memory] rss_mb=1200 heap_total_mb=300 heap_used_mb=250 external_mb=700 array_buffers_mb=650 pool_threads=4 pool_queue=5 pool_utilization=1 pool_busy_background=3 pool_queue_interactive=2'
    );
  });

  it('adds the running chat Word tasks so their child shows beside the upload ones', () => {
    expect(
      formatMemoryUsageLine(memory, {
        queueSize: 0,
        threads: 6,
        utilization: 0.5,
        busyBackground: 1,
        busyChatDocx: 1,
        queuedInteractive: 0,
      })
    ).toBe(
      '[memory] rss_mb=1200 heap_total_mb=300 heap_used_mb=250 external_mb=700 array_buffers_mb=650 pool_threads=6 pool_queue=0 pool_utilization=0.5 pool_busy_background=1 pool_busy_chat_docx=1 pool_queue_interactive=0'
    );
  });
});

describe('scheduleMemoryUsageLog', () => {
  function setup(sampleWorkerHeap?: () => Promise<number | null>) {
    const lines: string[] = [];
    const scheduled: { tick?: () => void; ms?: number; unrefs: number } = {
      unrefs: 0,
    };
    const handle = scheduleMemoryUsageLog({
      sampleMemory: () => memory,
      samplePool: () => null,
      sampleWorkerHeap,
      log: (line) => lines.push(line),
      setIntervalFn: (tick, ms) => {
        scheduled.tick = tick;
        scheduled.ms = ms;
        return {
          unref: () => {
            scheduled.unrefs += 1;
          },
        };
      },
    });
    return { lines, scheduled, handle };
  }

  it('logs once a minute and never keeps the process alive', () => {
    const { lines, scheduled } = setup();

    expect(scheduled.ms).toBe(MEMORY_USAGE_LOG_INTERVAL_MS);
    expect(scheduled.unrefs).toBe(1);
    expect(lines).toEqual([]);
  });

  const flush = () => new Promise((resolve) => setImmediate(resolve));

  it('writes one line per tick', async () => {
    const { lines, scheduled } = setup();

    scheduled.tick?.();
    scheduled.tick?.();
    await flush();

    expect(lines).toEqual([
      formatMemoryUsageLine(memory, null),
      formatMemoryUsageLine(memory, null),
    ]);
  });

  it('includes the worker heap sample in the line', async () => {
    const { lines, scheduled } = setup(async () => 900 * MB);

    scheduled.tick?.();
    await flush();

    expect(lines).toEqual([formatMemoryUsageLine(memory, null, 900 * MB)]);
  });

  it('still logs when the worker heap sample fails', async () => {
    const { lines, scheduled } = setup(async () => {
      throw new Error('worker exiting');
    });

    scheduled.tick?.();
    await flush();

    expect(lines).toEqual([formatMemoryUsageLine(memory, null)]);
  });
});
