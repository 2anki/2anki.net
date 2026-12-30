import { spawn } from 'node:child_process';
import path from 'node:path';

import { CREATE_DECK_DIR } from '../constants';
import { PYTHON } from './CardGenerator';
import { markTimedOut } from '../subprocess/killOnTimeout';
import { logToolDuration } from '../subprocess/logToolDuration';

const MERGE_SCRIPT_PATH = path.join(CREATE_DECK_DIR, 'merge_decks.py');
const NOTHING_MERGED = 3;
export const MERGE_TIMEOUT_MS = 60_000;
export const MAX_WAITING_MERGES = 2;

export interface MergeSource {
  path: string;
  name: string;
}

export type MergeResult =
  | { index: number; status: 'merged'; notes: number; duplicates: number }
  | { index: number; status: 'refused'; reason: string };

export class MergeQueueFullError extends Error {
  constructor() {
    super('merge queue full');
    this.name = 'MergeQueueFullError';
  }
}

function parseResult(line: string): MergeResult | null {
  try {
    const parsed = JSON.parse(line) as Record<string, unknown>;
    if (typeof parsed.index !== 'number') return null;
    if (
      parsed.status === 'merged' &&
      typeof parsed.notes === 'number' &&
      typeof parsed.duplicates === 'number'
    ) {
      return {
        index: parsed.index,
        status: 'merged',
        notes: parsed.notes,
        duplicates: parsed.duplicates,
      };
    }
    if (parsed.status === 'refused' && typeof parsed.reason === 'string') {
      return { index: parsed.index, status: 'refused', reason: parsed.reason };
    }
    return null;
  } catch {
    return null;
  }
}

function runMerge(
  outPath: string,
  parent: string,
  sources: MergeSource[],
  signal?: AbortSignal
): Promise<MergeResult[]> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const sourceArgs = sources.flatMap((source) => [source.path, source.name]);
    const child = spawn(
      PYTHON(),
      [MERGE_SCRIPT_PATH, outPath, parent, ...sourceArgs],
      { cwd: CREATE_DECK_DIR, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    logToolDuration(child, 'python_merge');
    let stdout = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        markTimedOut(child);
      }
      child.kill('SIGKILL');
    }, MERGE_TIMEOUT_MS);
    const killOnAbort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', killOnAbort, { once: true });
    const settle = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', killOnAbort);
    };
    child.on('error', (error) => {
      settle();
      reject(error);
    });
    child.on('close', (code, exitSignal) => {
      settle();
      if (code !== 0 && code !== NOTHING_MERGED) {
        reject(new Error(`merge_decks ended: ${code ?? exitSignal}`));
        return;
      }
      const results = stdout
        .split('\n')
        .filter((line) => line.trim().length > 0)
        .map(parseResult);
      if (
        results.length !== sources.length ||
        results.some((result) => result == null)
      ) {
        reject(new Error('merge_decks printed an unexpected result'));
        return;
      }
      resolve(results as MergeResult[]);
    });
  });
}

let queue: Promise<unknown> = Promise.resolve();
let waiting = 0;

export function isMergeQueueFull(): boolean {
  return waiting >= MAX_WAITING_MERGES;
}

// One Python merge at a time on the box; a request past the waiting cap is
// refused straight away rather than held while the user watches a spinner.
export function mergeDecks(
  outPath: string,
  parent: string,
  sources: MergeSource[],
  signal?: AbortSignal
): Promise<MergeResult[]> {
  if (isMergeQueueFull()) {
    return Promise.reject(new MergeQueueFullError());
  }
  waiting += 1;
  const work = () => runMerge(outPath, parent, sources, signal);
  const run = queue.then(work, work).finally(() => {
    waiting -= 1;
  });
  queue = run.catch(() => undefined);
  return run;
}
