// The conversion process pool rejects in-flight tasks with this exact message
// when it force-drains on a graceful-shutdown timeout. The marker is matched by
// isWorkerTerminationError so callers (NotionController) mark the job
// 'interrupted' rather than 'failed' — the server restarted, the user retries.
export const WORKER_TERMINATION_MESSAGE = 'Terminating worker thread';

export function createWorkerTerminationError(): Error {
  return new Error(WORKER_TERMINATION_MESSAGE);
}

export function isWorkerTerminationError(err: unknown): boolean {
  return err instanceof Error && err.message === WORKER_TERMINATION_MESSAGE;
}

export const WORKER_INTERRUPTED_REASON =
  'The server restarted while converting this file. Upload it again to retry.';

export const NOTION_RESUMING_REASON =
  'The server restarted while converting this page. It starts again on its own within 10 minutes.';

// An upload conversion the pool stopped at its run limit. The code is the one
// jobFailureReason already answers with the time-budget copy.
export class ConversionTimedOutError extends Error {
  readonly code = 'WORKER_TIMEOUT';

  constructor(readonly runMs: number) {
    super(`Conversion stopped at its run limit (run_ms=${runMs})`);
    this.name = 'ConversionTimedOutError';
  }
}

export function isConversionTimedOutError(
  err: unknown
): err is ConversionTimedOutError {
  return err instanceof ConversionTimedOutError;
}

// A task the pool turned away before any child ran it: it waited in the queue
// past its limit, or its owner already had as many chat Word tasks in flight as
// one owner may.
export type QueueRefusalReason =
  | 'queue_wait'
  | 'owner_queue_full'
  | 'lane_busy';

export class ConversionQueueRefusedError extends Error {
  readonly code = 'QUEUE_REFUSED';

  constructor(
    readonly reason: QueueRefusalReason,
    readonly waitMs: number
  ) {
    super(
      `Conversion refused before it ran (reason=${reason} wait_ms=${waitMs})`
    );
    this.name = 'ConversionQueueRefusedError';
  }
}

export function isConversionQueueRefusedError(
  err: unknown
): err is ConversionQueueRefusedError {
  return err instanceof ConversionQueueRefusedError;
}

// A conversion child that dies mid-task (OOM kill, segfault in Python/Chromium,
// an uncaught exception that exits the process) rejects its task with this so
// the pool can spawn a replacement and the caller can mark the job failed with a
// user-facing reason. A worker-thread crash used to leave the Notion job stuck
// in 'started' with no rejection at all.
export class ConversionChildCrashedError extends Error {
  readonly exitCode: number | null;

  readonly signal: NodeJS.Signals | null;

  readonly lastRssBytes: number | null;

  readonly childReason: string;

  constructor(params: {
    exitCode: number | null;
    signal: NodeJS.Signals | null;
    lastRssBytes: number | null;
    reason: string;
  }) {
    super(
      `Conversion process crashed (reason=${params.reason} exit=${params.exitCode ?? 'null'} signal=${params.signal ?? 'null'} rss=${params.lastRssBytes ?? 'unknown'})`
    );
    this.name = 'ConversionChildCrashedError';
    this.exitCode = params.exitCode;
    this.signal = params.signal;
    this.lastRssBytes = params.lastRssBytes;
    this.childReason = params.reason;
  }
}

export function isConversionChildCrashedError(
  err: unknown
): err is ConversionChildCrashedError {
  return err instanceof ConversionChildCrashedError;
}

// V8 aborts the process when a conversion reaches the child's heap ceiling, so
// the parent sees the child exit on SIGABRT rather than an error it can read.
export function isConversionOutOfMemoryError(
  err: unknown
): err is ConversionChildCrashedError {
  return isConversionChildCrashedError(err) && err.signal === 'SIGABRT';
}
