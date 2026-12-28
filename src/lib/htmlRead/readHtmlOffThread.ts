import path from 'node:path';
// The limit is wall-clock time a worker spends on a read, so it takes the timers
// module itself: a caller's test that fakes the global timers must not end reads.
import { clearTimeout, setTimeout } from 'node:timers';
import { Worker } from 'node:worker_threads';

import { AI_FILE_CONCURRENCY } from '../claude/aiFileConcurrency';
import {
  HtmlNestedTooDeeplyError,
  HtmlTooLargeToParseError,
  isHtmlNestedTooDeeplyError,
  isHtmlTooLargeToParseError,
} from '../parser/htmlTooLargeToParse';
import {
  ConversionQueueRefusedError,
  type QueueRefusalReason,
} from '../workerTermination';
import type { HtmlReadResult, HtmlReadTask } from './htmlReadTasks';

// Pages the in-process tag work limit lets through can read in about 4 seconds
// on an idle box and 9 on a loaded one, the real fixtures in under 50 ms.
// Thirty seconds is the run limit a chat Word attachment already has in the
// conversion child (CHAT_DOCX_RUN_LIMIT_MS), more than three times the loaded
// read.
export const HTML_READ_TIMEOUT_MS = 30_000;
export const HTML_READ_WORKERS = 2;
// A real page reads in under 50 ms, so sixteen waiting reads clear in well
// under a second; at the time limit they wait at most four minutes.
export const HTML_READ_QUEUE_LIMIT = 16;
// A preview or a census that is turned away costs the visitor nothing they
// asked for, so they wait in half the queue and leave the rest to chat
// attachments and Claude decks.
export const HTML_READ_BACKGROUND_QUEUE_LIMIT = 8;
const BACKGROUND_TASKS: ReadonlySet<HtmlReadTask> = new Set([
  'previewText',
  'census',
]);
// A Claude deck reads AI_FILE_CONCURRENCY files at once under its owner, so
// two decks and a chat page or a preview fit, while one owner can hold at most
// half the queue.
export const HTML_READ_OWNER_LIMIT = 2 * AI_FILE_CONCURRENCY + 2;
// A worker that sends neither ready nor an exit would hold its waiting reads,
// and so its owners' places, for good. A worker starts in well under a second.
export const HTML_READ_WORKER_START_MS = 30_000;
// Each worker heap lives inside the server process. 500,000 paragraphs, a
// 4 MB page, read in 512 MB; 600,000 run out of it and are refused as too
// large to parse.
export const HTML_READ_WORKER_HEAP_MB = 512;

export interface HtmlReadRequest {
  id: number;
  task: HtmlReadTask;
  html: string;
}

export type HtmlReadReply =
  | { type: 'ready' }
  | { type: 'done'; id: number; value: unknown }
  | { type: 'failed'; id: number; name: string; message: string };

interface Job {
  id: number;
  task: HtmlReadTask;
  html: string;
  timeoutMs: number;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface Slot {
  worker: Worker;
  ready: boolean;
  job: Job | null;
  timer: NodeJS.Timeout | null;
}

// A worker leaves `serving` the moment it is stopped or fails, and leaves
// `running` only once its thread has exited.
const serving = new Set<Slot>();
const running = new Set<Slot>();
const waiting: Job[] = [];
const readsByOwner = new Map<string, number>();
let lastJobId = 0;

function workerEntry(): { filename: string; execArgv: string[] } {
  if (__filename.endsWith('.ts')) {
    return {
      filename: path.join(__dirname, 'htmlReadWorker.ts'),
      execArgv: ['--require', 'tsx/cjs'],
    };
  }
  return { filename: path.join(__dirname, 'htmlReadWorker.js'), execArgv: [] };
}

function rebuiltFailure(name: string, message: string): Error {
  const failure = new Error(message);
  failure.name = name;
  if (isHtmlNestedTooDeeplyError(failure))
    return new HtmlNestedTooDeeplyError();
  if (isHtmlTooLargeToParseError(failure))
    return new HtmlTooLargeToParseError();
  return failure;
}

function workerFailure(error: Error): Error {
  const { code } = error as NodeJS.ErrnoException;
  if (code === 'ERR_WORKER_OUT_OF_MEMORY')
    return new HtmlTooLargeToParseError();
  return error;
}

function settle(slot: Slot): Job | null {
  const { job } = slot;
  if (slot.timer != null) clearTimeout(slot.timer);
  slot.timer = null;
  slot.job = null;
  return job;
}

function retire(slot: Slot, failure: Error): void {
  if (!serving.delete(slot)) return;
  settle(slot)?.reject(failure);
  if (!slot.ready) {
    console.warn('[htmlRead] worker failed to start', {
      reason: failure.name,
      waiting: waiting.length,
    });
    for (const job of waiting.splice(0)) job.reject(failure);
  }
  pump();
}

function timedOut(slot: Slot): void {
  const job = settle(slot);
  serving.delete(slot);
  slot.worker.terminate().catch(() => undefined);
  if (job != null) {
    console.warn('[htmlRead] read over the time limit, worker stopped', {
      task: job.task,
      bytes: job.html.length,
      timeoutMs: job.timeoutMs,
    });
    job.reject(new HtmlNestedTooDeeplyError());
  }
  pump();
}

function startTimedOut(slot: Slot): void {
  slot.timer = null;
  slot.worker.terminate().catch(() => undefined);
  retire(slot, new Error('html read worker did not start'));
}

function onReply(slot: Slot, reply: HtmlReadReply): void {
  if (reply.type === 'ready') {
    if (slot.timer != null) clearTimeout(slot.timer);
    slot.timer = null;
    slot.ready = true;
    pump();
    return;
  }
  if (slot.job?.id !== reply.id) return;
  const job = settle(slot);
  if (reply.type === 'done') {
    job?.resolve(reply.value);
  } else {
    job?.reject(rebuiltFailure(reply.name, reply.message));
  }
  pump();
}

function startSlot(): void {
  const { filename, execArgv } = workerEntry();
  const worker = new Worker(filename, {
    execArgv,
    resourceLimits: { maxOldGenerationSizeMb: HTML_READ_WORKER_HEAP_MB },
  });
  worker.unref();
  const slot: Slot = { worker, ready: false, job: null, timer: null };
  slot.timer = setTimeout(() => startTimedOut(slot), HTML_READ_WORKER_START_MS);
  serving.add(slot);
  running.add(slot);
  worker.on('message', (reply: HtmlReadReply) => onReply(slot, reply));
  worker.on('error', (error: Error) => retire(slot, workerFailure(error)));
  worker.on('exit', () => {
    running.delete(slot);
    retire(slot, new Error('html read worker exited'));
  });
}

function dispatch(slot: Slot, job: Job): void {
  slot.job = job;
  slot.timer = setTimeout(() => timedOut(slot), job.timeoutMs);
  const request: HtmlReadRequest = {
    id: job.id,
    task: job.task,
    html: job.html,
  };
  slot.worker.postMessage(request);
}

function pump(): void {
  for (const slot of serving) {
    const job = slot.ready && slot.job == null ? waiting.shift() : undefined;
    if (job != null) dispatch(slot, job);
  }
  let starting = [...serving].filter((slot) => !slot.ready).length;
  while (waiting.length > starting && serving.size < HTML_READ_WORKERS) {
    startSlot();
    starting += 1;
  }
}

function refusal(task: HtmlReadTask, owner: string): QueueRefusalReason | null {
  if ((readsByOwner.get(owner) ?? 0) >= HTML_READ_OWNER_LIMIT) {
    return 'owner_queue_full';
  }
  const limit = BACKGROUND_TASKS.has(task)
    ? HTML_READ_BACKGROUND_QUEUE_LIMIT
    : HTML_READ_QUEUE_LIMIT;
  return waiting.length >= limit ? 'lane_busy' : null;
}

function holdOwnerRead(owner: string): () => void {
  readsByOwner.set(owner, (readsByOwner.get(owner) ?? 0) + 1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const left = (readsByOwner.get(owner) ?? 1) - 1;
    if (left > 0) readsByOwner.set(owner, left);
    else readsByOwner.delete(owner);
  };
}

// The time limit starts once a worker takes the read, so a read queued behind
// another or behind a worker's start is not charged for the wait. A read the
// worker is stopped for is refused the way a page over the tag work limit is.
// A read that finds the queue full, or its owner at its cap, is refused as
// busy: the page may be fine, so the caller answers with a try-again.
export function readHtmlOffThread<Task extends HtmlReadTask>(
  task: Task,
  html: string,
  owner: string,
  timeoutMs: number = HTML_READ_TIMEOUT_MS
): Promise<HtmlReadResult<Task>> {
  return new Promise<HtmlReadResult<Task>>((resolve, reject) => {
    const refused = refusal(task, owner);
    if (refused != null) {
      console.warn('[htmlRead] read refused as busy', {
        task,
        reason: refused,
        bytes: html.length,
        waiting: waiting.length,
      });
      reject(new ConversionQueueRefusedError(refused, 0));
      return;
    }
    const release = holdOwnerRead(owner);
    lastJobId += 1;
    waiting.push({
      id: lastJobId,
      task,
      html,
      timeoutMs,
      resolve: (value) => {
        release();
        resolve(value as HtmlReadResult<Task>);
      },
      reject: (error) => {
        release();
        reject(error);
      },
    });
    pump();
  });
}

export function runningHtmlReadWorkers(): number {
  return running.size;
}
