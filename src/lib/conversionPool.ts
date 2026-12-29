import { fork } from 'node:child_process';
import type {
  UploadGenerationResult,
  UploadGenerationTask,
} from '../usecases/uploads/uploadGenerationTypes';
import {
  resolveConversionWorkers,
  resolveConversionWorkerRecycleTasks,
} from './pythonWorkerBudget';
import {
  MAX_OLD_GENERATION_SIZE_MB,
  CONVERSION_CHILD_RETIRE_RSS_MB,
  CONVERSION_CHILD_GUARD_RSS_MB,
} from './conversionMemoryLimits';
import {
  ConversionProcessPool,
  ForkFn,
  PooledChild,
  RunningTask,
  buildChildEnv,
  resolveConversionChildEntry,
} from './conversionProcessPool';
import { pinConversionTaskInput } from './conversionTaskInput';
import { createWorkerTerminationError } from './workerTermination';
import { notionTokenCooldowns } from '../services/NotionService/helpers/notionTokenCooldown';
import type { ConversionWorkerRequest } from './conversionRequestTypes';

export { resolveConversionWorkers } from './pythonWorkerBudget';
export type { ConversionWorkerRequest } from './conversionRequestTypes';

// What a stopping process gives its running conversions. Uploads can run longer
// (UPLOAD_RUN_LIMIT_MS), so a deploy waits for them before it stops the old
// color (wait_for_uploads in scripts/deploy-blue-green.sh); gracefulShutdown
// adds a small reserve on top for the trailing DB teardown.
export const POOL_CLOSE_TIMEOUT_MS = 80_000;

// Conversions run in a pool of forked child processes that exit when they
// retire, so whatever a conversion leaks (glibc arenas, native buffers,
// ratcheted V8 old-gen) goes back to the OS at the process boundary — the one
// guarantee a lifetime worker-thread pool could not give. The V8 old-gen cap is
// re-exported for the zip extractor to size its ceilings under.
export { MAX_OLD_GENERATION_SIZE_MB };

let pool: ConversionProcessPool | null = null;
let shuttingDown = false;

const BYTES_PER_MB = 1024 * 1024;

const defaultForkFn: ForkFn = (modulePath, args, options) =>
  fork(modulePath, args, options) as unknown as PooledChild;

export function resetConversionPoolForTesting(): void {
  pool = null;
  shuttingDown = false;
}

export function useConversionPoolForTesting(
  testPool: ConversionProcessPool
): void {
  pool = testPool;
  shuttingDown = false;
}

export function initConversionPool(): ConversionProcessPool {
  if (pool) return pool;
  const entry = resolveConversionChildEntry(__filename);
  pool = new ConversionProcessPool({
    forkFn: defaultForkFn,
    childModulePath: entry.filename,
    childExecArgv: entry.execArgv,
    childEnv: buildChildEnv(process.env),
    maxChildren: resolveConversionWorkers(),
    recycleTasks: resolveConversionWorkerRecycleTasks(),
    retireRssBytes: CONVERSION_CHILD_RETIRE_RSS_MB * BYTES_PER_MB,
    guardRssBytes: CONVERSION_CHILD_GUARD_RSS_MB * BYTES_PER_MB,
    notionCooldowns: notionTokenCooldowns,
  });
  pool.start();
  return pool;
}

// Once the drain has begun, work that has not reached the pool yet is refused
// with the same error the drain timeout uses, so callers mark the job
// interrupted and the user retries on the new color. Letting it through would
// start a fresh pool nobody drains, with children the exit then orphans.
export function getConversionPool(): ConversionProcessPool {
  if (shuttingDown) throw createWorkerTerminationError();
  return initConversionPool();
}

export function describeConversionPool(): {
  queueSize: number;
  threads: number;
  utilization: number;
  children: number;
  childrenRssMb: number;
  busyBackground: number;
  busyChatDocx: number;
  queuedInteractive: number;
  oldestInteractiveWaitMs: number;
  uploadRuns: RunningTask[];
  backgroundRuns: RunningTask[];
} | null {
  if (pool == null) return null;
  return pool.describe();
}

export async function runConversion(
  request: ConversionWorkerRequest
): Promise<void> {
  await getConversionPool().runTask(
    { type: 'conversion', request },
    undefined,
    { kind: 'background', owner: String(request.owner) }
  );
}

export async function runUploadGeneration(
  task: UploadGenerationTask,
  onProgress?: (step: string) => void
): Promise<UploadGenerationResult> {
  // Pin each uploaded file onto disk off the hot IPC path so nothing is copied
  // into the child over the channel, then remove the directory once the child
  // has finished reading it (success or crash).
  const pinned = await pinConversionTaskInput(task);
  try {
    const value = await getConversionPool().runTask(
      { type: 'upload', task: pinned.task },
      onProgress
    );
    return value as UploadGenerationResult;
  } finally {
    await pinned.cleanup();
  }
}

export const CHAT_DOCX_RUN_LIMIT_MS = 30_000;

// The upload census is only a log line or an optional reading, so it runs in
// the chat Word child only when that lane is empty, gives way to any chat
// attachment that queues after it, and gets a short run limit. The queue limit
// covers forking the child, which is the only wait an empty lane has.
export const CENSUS_DOCX_RUN_LIMIT_MS = 10_000;
export const CENSUS_DOCX_QUEUE_WAIT_LIMIT_MS = 5_000;
const CENSUS_LANE_OWNER = 'census';

function docxHtmlPayload(data: Buffer, maxHtmlChars: number) {
  return { type: 'docx-html', data, maxHtmlChars };
}

function htmlOf(value: unknown): string {
  if (typeof value !== 'string') {
    throw new TypeError('[conversion-pool] docx-html answered without HTML');
  }
  return value;
}

export async function runDocxToHtml(
  data: Buffer,
  owner: number,
  maxHtmlChars: number
): Promise<string> {
  return htmlOf(
    await getConversionPool().runTask(
      docxHtmlPayload(data, maxHtmlChars),
      undefined,
      { kind: 'chat-docx', owner: String(owner) },
      CHAT_DOCX_RUN_LIMIT_MS
    )
  );
}

export async function runCensusDocxToHtml(
  data: Buffer,
  maxHtmlChars: number
): Promise<string> {
  return htmlOf(
    await getConversionPool().runSpareChatDocxTask(
      docxHtmlPayload(data, maxHtmlChars),
      CENSUS_LANE_OWNER,
      CENSUS_DOCX_RUN_LIMIT_MS,
      CENSUS_DOCX_QUEUE_WAIT_LIMIT_MS
    )
  );
}

export async function shutdownConversionPool(
  options: { timeoutMs?: number } = {}
): Promise<void> {
  shuttingDown = true;
  if (pool == null) return;
  const handle = pool;
  try {
    await handle.shutdown(options.timeoutMs);
  } finally {
    if (pool === handle) pool = null;
  }
}
