export const MEMORY_USAGE_LOG_INTERVAL_MS = 60 * 1000;

const BYTES_PER_MB = 1024 * 1024;

type MemorySample = Pick<
  NodeJS.MemoryUsage,
  'rss' | 'heapTotal' | 'heapUsed' | 'external' | 'arrayBuffers'
>;

interface PoolSample {
  queueSize: number;
  threads: number;
  utilization: number;
  children?: number;
  childrenRssMb?: number;
  busyBackground?: number;
  busyChatDocx?: number;
  queuedInteractive?: number;
}

interface IntervalHandle {
  unref(): unknown;
}

interface MemoryUsageLogDeps<H extends IntervalHandle> {
  sampleMemory?: () => MemorySample;
  samplePool: () => PoolSample | null;
  sampleWorkerHeap?: () => Promise<number | null>;
  log?: (line: string) => void;
  setIntervalFn: (tick: () => void, ms: number) => H;
  intervalMs?: number;
}

const toMb = (bytes: number) => Math.round(bytes / BYTES_PER_MB);

export function formatMemoryUsageLine(
  memory: MemorySample,
  pool: PoolSample | null,
  workerHeapUsedBytes: number | null = null
): string {
  const fields = [
    `rss_mb=${toMb(memory.rss)}`,
    `heap_total_mb=${toMb(memory.heapTotal)}`,
    `heap_used_mb=${toMb(memory.heapUsed)}`,
    `external_mb=${toMb(memory.external)}`,
    `array_buffers_mb=${toMb(memory.arrayBuffers)}`,
  ];
  if (pool != null) {
    fields.push(
      `pool_threads=${pool.threads}`,
      `pool_queue=${pool.queueSize}`,
      `pool_utilization=${pool.utilization}`
    );
    if (pool.children != null) {
      fields.push(`pool_children=${pool.children}`);
    }
    if (pool.childrenRssMb != null) {
      fields.push(`children_rss_mb=${pool.childrenRssMb}`);
    }
    if (pool.busyBackground != null) {
      fields.push(`pool_busy_background=${pool.busyBackground}`);
    }
    if (pool.busyChatDocx != null) {
      fields.push(`pool_busy_chat_docx=${pool.busyChatDocx}`);
    }
    if (pool.queuedInteractive != null) {
      fields.push(`pool_queue_interactive=${pool.queuedInteractive}`);
    }
  }
  if (workerHeapUsedBytes != null) {
    fields.push(`worker_heap_used_mb=${toMb(workerHeapUsedBytes)}`);
  }
  return `[memory] ${fields.join(' ')}`;
}

export function scheduleMemoryUsageLog<H extends IntervalHandle>(
  deps: MemoryUsageLogDeps<H>
): H {
  const sampleMemory = deps.sampleMemory ?? (() => process.memoryUsage());
  const log = deps.log ?? ((line: string) => console.info(line));
  const sampleWorkerHeap = deps.sampleWorkerHeap ?? (async () => null);

  const tick = async () => {
    const workerHeap = await sampleWorkerHeap().catch(() => null);
    log(formatMemoryUsageLine(sampleMemory(), deps.samplePool(), workerHeap));
  };

  const handle = deps.setIntervalFn(() => {
    void tick();
  }, deps.intervalMs ?? MEMORY_USAGE_LOG_INTERVAL_MS);
  handle.unref();
  return handle;
}
