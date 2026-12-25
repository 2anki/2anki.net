import fs from 'node:fs';
import path from 'node:path';

import { vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  ConversionProcessPool,
  ForkFn,
  PooledChild,
  ProcessPoolDeps,
  buildChildEnv,
  CHAT_DOCX_QUEUE_WAIT_LIMIT_MS,
  resolveConversionChildEntry,
  UPLOAD_RUN_LIMIT_MS,
  defaultRssReader,
  readProcRss,
  readPsRss,
} from './conversionProcessPool';
import {
  ChildMemorySample,
  ParentToChildMessage,
  SerializedTaskError,
} from './conversionChildProtocol';
import {
  ConversionChildCrashedError,
  ConversionQueueRefusedError,
  ConversionTimedOutError,
  isWorkerTerminationError,
} from './workerTermination';
import { NotionTokenCooldowns } from '../services/NotionService/helpers/notionTokenCooldown';

class FakeChild extends EventEmitter {
  pid: number;

  connected = true;

  readonly sent: ParentToChildMessage[] = [];

  killed: NodeJS.Signals | number | null = null;

  constructor(pid: number) {
    super();
    this.pid = pid;
  }

  send(message: ParentToChildMessage): boolean {
    this.sent.push(message);
    return true;
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killed = signal ?? 'SIGTERM';
    this.connected = false;
    this.emit('exit', null, typeof signal === 'string' ? signal : 'SIGKILL');
    return true;
  }

  disconnect(): void {
    this.connected = false;
  }

  ready(): void {
    this.emit('message', { kind: 'ready' });
  }

  result(taskId: number, value: unknown, rssBytes = 0): void {
    this.emit('message', { kind: 'result', taskId, rssBytes, value });
  }

  failTask(taskId: number, error: SerializedTaskError, rssBytes = 0): void {
    this.emit('message', { kind: 'error', taskId, rssBytes, error });
  }

  progress(taskId: number, step: string): void {
    this.emit('message', { kind: 'progress', taskId, step });
  }

  heartbeat(memory: ChildMemorySample): void {
    this.emit('message', { kind: 'heartbeat', memory });
  }

  crash(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.connected = false;
    this.emit('exit', code, signal);
  }

  sentKinds(): string[] {
    return this.sent.map((m) => m.kind);
  }
}

interface FakeTimer {
  id: number;
  cb: () => void;
  ms: number;
}

function makeTimers() {
  const timeouts: FakeTimer[] = [];
  const intervals: FakeTimer[] = [];
  let nextId = 1;
  const api = {
    setTimeoutFn: (cb: () => void, ms: number) => {
      const handle = { id: nextId++, cb, ms };
      timeouts.push(handle);
      return handle;
    },
    clearTimeoutFn: (handle: unknown) => {
      const i = timeouts.indexOf(handle as FakeTimer);
      if (i >= 0) timeouts.splice(i, 1);
    },
    setIntervalFn: (cb: () => void, ms: number) => {
      const handle = { id: nextId++, cb, ms };
      intervals.push(handle);
      return handle;
    },
    clearIntervalFn: (handle: unknown) => {
      const i = intervals.indexOf(handle as FakeTimer);
      if (i >= 0) intervals.splice(i, 1);
    },
  };
  return {
    api,
    fireTimeouts: () => {
      const due = timeouts.splice(0);
      due.forEach((t) => t.cb());
    },
    fireTimeoutsOf: (ms: number) => {
      const due = timeouts.filter((t) => t.ms === ms);
      due.forEach((t) => timeouts.splice(timeouts.indexOf(t), 1));
      due.forEach((t) => t.cb());
    },
    tickIntervals: () => {
      [...intervals].forEach((t) => t.cb());
    },
    timeoutMs: () => timeouts.map((t) => t.ms),
    intervalMs: () => intervals.map((t) => t.ms),
  };
}

const taskLines = (logs: string[]) =>
  logs.filter((line) => line.startsWith('[conversion-pool] task '));

function makePool(overrides: Partial<ProcessPoolDeps> = {}) {
  const created: FakeChild[] = [];
  let nextPid = 1000;
  const forkFn: ForkFn = () => {
    const child = new FakeChild(++nextPid);
    created.push(child);
    return child as unknown as PooledChild;
  };
  const timers = makeTimers();
  const logs: string[] = [];
  const warns: string[] = [];
  const killGroupFn = vi.fn();
  const pool = new ConversionProcessPool({
    forkFn,
    childModulePath: '/app/src/lib/conversionChild.js',
    childExecArgv: [],
    childEnv: {},
    maxChildren: 2,
    recycleTasks: 50,
    retireRssBytes: 1_000_000_000,
    guardRssBytes: 2_000_000_000,
    killGraceMs: 10_000,
    rssPollMs: 5_000,
    readChildRss: () => null,
    killGroupFn,
    log: (line) => logs.push(line),
    warn: (line) => warns.push(line),
    ...timers.api,
    ...overrides,
  });
  return { pool, created, timers, logs, warns, killGroupFn };
}

describe('resolveConversionChildEntry', () => {
  it('forks the compiled child without tsx when running from .js', () => {
    expect(
      resolveConversionChildEntry('/srv/app/src/lib/conversionPool.js')
    ).toEqual({
      filename: '/srv/app/src/lib/conversionChild.js',
      execArgv: ['--max-old-space-size=1024'],
    });
  });

  it('forks the TypeScript child through tsx when running from source', () => {
    expect(
      resolveConversionChildEntry('/repo/src/lib/conversionPool.ts')
    ).toEqual({
      filename: '/repo/src/lib/conversionChild.ts',
      execArgv: ['--require', 'tsx/cjs', '--max-old-space-size=1024'],
    });
  });
});

describe('buildChildEnv', () => {
  it('strips NODE_OPTIONS and sets child + DB pool env', () => {
    const env = buildChildEnv({
      NODE_OPTIONS: '--max-old-space-size=16384',
      DATABASE_URL: 'postgres://x',
    });
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.CONVERSION_CHILD).toBe('1');
    expect(env.PGAPPNAME).toBe('2anki-conversion-child');
    expect(env.DATABASE_POOL_MIN).toBe('0');
    expect(env.DATABASE_POOL_MAX).toBe('3');
    expect(env.DATABASE_URL).toBe('postgres://x');
  });
});

describe('ConversionProcessPool scheduling', () => {
  it('spawns one warm child on start', () => {
    const { pool, created } = makePool();
    pool.start();
    expect(created).toHaveLength(1);
  });

  it('dispatches queued tasks FIFO and never exceeds the child cap', async () => {
    const { pool, created } = makePool({ maxChildren: 2 });
    pool.start();
    const first = pool.runTask('task-1');
    const second = pool.runTask('task-2');
    const third = pool.runTask('task-3');

    expect(created).toHaveLength(2);
    const taskIdsFor = (child: FakeChild) =>
      child.sent
        .filter((m) => m.kind === 'task')
        .map((m) => (m as { taskId: number }).taskId);

    created[0].ready();
    created[1].ready();
    // FIFO: the first two tasks go to the two children in spawn order.
    expect(taskIdsFor(created[0])).toEqual([1]);
    expect(taskIdsFor(created[1])).toEqual([2]);

    created[0].result(1, 'r1', 10);
    await first;
    // The next queued task (3) goes to the first child to free up — never a
    // third child, because the cap is 2.
    expect(created).toHaveLength(2);
    expect(taskIdsFor(created[0])).toEqual([1, 3]);

    created[1].result(2, 'r2', 10);
    created[0].result(3, 'r3', 10);
    expect(await second).toBe('r2');
    expect(await third).toBe('r3');
    expect(await first).toBe('r1');
  });

  it('retires a child after the recycle task budget', async () => {
    const { pool, created } = makePool({ recycleTasks: 2 });
    pool.start();
    const a = pool.runTask('a');
    created[0].ready();
    created[0].result(1, 'ra', 10);
    await a;
    const b = pool.runTask('b');
    created[0].result(2, 'rb', 10);
    await b;
    expect(created[0].sentKinds()).toContain('retire');
  });

  it('retires a child when its post-task RSS crosses the threshold', async () => {
    const { pool, created, logs } = makePool({ retireRssBytes: 1_000 });
    pool.start();
    const a = pool.runTask('a');
    created[0].ready();
    created[0].result(1, 'ra', 5_000);
    await a;
    expect(created[0].sentKinds()).toContain('retire');
    expect(
      logs.some((l) => l.includes('retired') && l.includes('reason=rss'))
    ).toBe(true);
  });

  it('rejects a crashed in-flight task and spawns a replacement', async () => {
    const { pool, created } = makePool();
    pool.start();
    const run = pool.runTask('a');
    created[0].ready();
    created[0].crash(137, 'SIGKILL');
    await expect(run).rejects.toBeInstanceOf(ConversionChildCrashedError);
    expect(created).toHaveLength(2);
  });

  it('logs the RSS guard crossing but does not kill (log-only first)', () => {
    const { pool, created, warns, killGroupFn, timers } = makePool({
      guardRssBytes: 1_000,
      readChildRss: () => 5_000,
    });
    pool.start();
    timers.tickIntervals();
    expect(warns.some((l) => l.includes('rss-guard'))).toBe(true);
    expect(killGroupFn).not.toHaveBeenCalled();
    expect(created[0].killed).toBeNull();
  });

  it('routes progress to the task that owns the taskId', () => {
    const { pool, created } = makePool();
    pool.start();
    const onProgress = vi.fn();
    pool.runTask('a', onProgress);
    created[0].ready();
    created[0].progress(1, 'step-x');
    created[0].progress(2, 'wrong-task');
    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(onProgress).toHaveBeenCalledWith('step-x');
  });

  it('resolves a drain once in-flight work finishes', async () => {
    const { pool, created } = makePool();
    pool.start();
    const run = pool.runTask('a');
    created[0].ready();
    created[0].result(1, 'ra', 10);
    await run;
    const done = pool.shutdown();
    await expect(done).resolves.toBeUndefined();
    expect(created[0].sentKinds()).toContain('retire');
  });

  it('on drain timeout rejects in-flight tasks and kills child groups', async () => {
    const { pool, created, timers, killGroupFn } = makePool();
    pool.start();
    const run = pool.runTask('a');
    created[0].ready();
    const done = pool.shutdown(1_000);
    timers.fireTimeouts();
    await expect(run).rejects.toThrow('Terminating worker thread');
    await expect(done).resolves.toBeUndefined();
    expect(killGroupFn).toHaveBeenCalledWith(created[0].pid, 'SIGKILL');
  });

  describe('background lane', () => {
    const taskIdsFor = (child: FakeChild) =>
      child.sent
        .filter((m) => m.kind === 'task')
        .map((m) => (m as { taskId: number }).taskId);

    const background = (owner: string) => ({
      kind: 'background' as const,
      owner,
    });

    it('keeps a child free for an upload queued behind long background tasks', () => {
      const { pool, created } = makePool({ maxChildren: 4 });
      pool.start();
      ['a', 'b', 'c', 'd'].forEach((owner) =>
        pool.runTask(`notion-${owner}`, undefined, background(owner))
      );
      pool.runTask('upload');
      created.forEach((child) => child.ready());

      const dispatched = created.flatMap(taskIdsFor);
      expect(dispatched).toHaveLength(4);
      expect(dispatched).toContain(5);
      expect(dispatched).not.toContain(4);
    });

    it('leaves the last child idle when only background tasks are queued', () => {
      const { pool, created } = makePool({ maxChildren: 4 });
      pool.start();
      ['a', 'b', 'c', 'd'].forEach((owner) =>
        pool.runTask(`notion-${owner}`, undefined, background(owner))
      );
      created.forEach((child) => child.ready());

      expect(created.flatMap(taskIdsFor).sort()).toEqual([1, 2, 3]);
      expect(pool.describe()).toMatchObject({
        queueSize: 1,
        busyBackground: 3,
        queuedInteractive: 0,
      });
    });

    it('dispatches another owner before a second task from a busy owner', () => {
      const { pool, created } = makePool({ maxChildren: 4 });
      pool.start();
      for (let i = 0; i < 5; i += 1) {
        pool.runTask(`notion-a-${i}`, undefined, background('a'));
      }
      pool.runTask('notion-b', undefined, background('b'));
      created[0].ready();
      created[1].ready();

      expect(taskIdsFor(created[0])).toEqual([1]);
      expect(taskIdsFor(created[1])).toEqual([6]);
    });

    it('lets one owner use the spare background slots when no one else waits', () => {
      const { pool, created } = makePool({ maxChildren: 4 });
      pool.start();
      for (let i = 0; i < 5; i += 1) {
        pool.runTask(`notion-a-${i}`, undefined, background('a'));
      }
      created.forEach((child) => child.ready());

      expect(created.flatMap(taskIdsFor).sort()).toEqual([1, 2, 3]);
    });

    it('holds one owner to three background tasks on a larger pool', () => {
      const { pool, created } = makePool({ maxChildren: 6 });
      pool.start();
      for (let i = 0; i < 6; i += 1) {
        pool.runTask(`notion-a-${i}`, undefined, background('a'));
      }
      created.forEach((child) => child.ready());

      expect(created.flatMap(taskIdsFor).sort()).toEqual([1, 2, 3]);
      expect(pool.describe()).toMatchObject({
        queueSize: 3,
        busyBackground: 3,
      });
    });

    it('starts another owner at once while one owner has a batch queued', () => {
      const { pool, created } = makePool({ maxChildren: 6 });
      pool.start();
      for (let i = 0; i < 6; i += 1) {
        pool.runTask(`notion-a-${i}`, undefined, background('a'));
      }
      created.forEach((child) => child.ready());
      pool.runTask('notion-b', undefined, background('b'));
      pool.runTask('notion-c', undefined, background('c'));
      created.forEach((child) => child.ready());

      const dispatched = created.flatMap(taskIdsFor).sort();
      expect(dispatched).toEqual([1, 2, 3, 7, 8]);
      expect(pool.describe()).toMatchObject({ busyBackground: 5 });
    });

    it('still runs background work on a single-child pool', () => {
      const { pool, created } = makePool({ maxChildren: 1 });
      pool.start();
      pool.runTask('notion-a', undefined, background('a'));
      created[0].ready();

      expect(taskIdsFor(created[0])).toEqual([1]);
    });

    it('drains queued background tasks on every child at shutdown', () => {
      const { pool, created } = makePool({ maxChildren: 2 });
      pool.start();
      for (let i = 0; i < 4; i += 1) {
        pool.runTask(`notion-a-${i}`, undefined, background('a'));
      }
      created.forEach((child) => child.ready());
      expect(created.flatMap(taskIdsFor)).toEqual([1]);

      void pool.shutdown();

      expect(created.flatMap(taskIdsFor).sort()).toEqual([1, 2]);
    });

    it('hands a freed background slot to the next upload first', async () => {
      const { pool, created } = makePool({ maxChildren: 2 });
      pool.start();
      const first = pool.runTask('notion-a', undefined, background('a'));
      pool.runTask('notion-b', undefined, background('b'));
      pool.runTask('upload-1');
      created.forEach((child) => child.ready());
      expect(created.flatMap(taskIdsFor).sort()).toEqual([1, 3]);

      created[0].result(1, 'done', 10);
      await first;
      expect(taskIdsFor(created[0])).toEqual([1, 2]);
    });
  });

  it('describe reports how long the oldest queued upload has waited', () => {
    let clock = 1_000;
    const { pool, created } = makePool({ maxChildren: 1, now: () => clock });
    pool.start();
    pool.runTask('upload-1');
    clock = 2_000;
    pool.runTask('notion-a', undefined, { kind: 'background', owner: 'a' });
    pool.runTask('upload-2');
    created[0].ready();
    clock = 61_000;

    expect(pool.describe().oldestInteractiveWaitMs).toBe(59_000);
  });

  it('describe reports how long each running task has held its child, by lane', () => {
    let clock = 1_000;
    const { pool, created } = makePool({ maxChildren: 3, now: () => clock });
    pool.start();
    pool.runTask('upload-1');
    pool.runTask('notion-a', undefined, { kind: 'background', owner: 'a' });
    created.forEach((child) => child.ready());
    clock = 11_000;
    pool.runTask('upload-2');
    created.forEach((child) => child.ready());
    clock = 31_000;

    const snapshot = pool.describe();
    expect([...snapshot.uploadRuns].sort((a, b) => a.runMs - b.runMs)).toEqual([
      { taskId: 3, pid: created[2].pid, runMs: 20_000 },
      { taskId: 1, pid: created[0].pid, runMs: 30_000 },
    ]);
    expect(snapshot.backgroundRuns).toEqual([
      { taskId: 2, pid: created[1].pid, runMs: 30_000 },
    ]);
  });

  it('describe counts a run from dispatch, not from when the task queued', () => {
    let clock = 1_000;
    const { pool, created } = makePool({ maxChildren: 1, now: () => clock });
    pool.start();
    pool.runTask('upload-1');
    pool.runTask('upload-2');
    created[0].ready();
    clock = 50_000;
    created[0].result(1, 'done');
    clock = 58_000;

    expect(pool.describe().uploadRuns).toEqual([
      { taskId: 2, pid: created[0].pid, runMs: 8_000 },
    ]);
  });

  it('describe stops counting a task once it has finished', async () => {
    let clock = 1_000;
    const { pool, created } = makePool({ maxChildren: 1, now: () => clock });
    pool.start();
    const task = pool.runTask('upload-1');
    created[0].ready();
    clock = 90_000;
    created[0].result(1, 'done');
    await task;
    clock = 500_000;

    expect(pool.describe()).toMatchObject({
      uploadRuns: [],
      backgroundRuns: [],
    });
  });

  it('describe stops counting a task whose child crashed', async () => {
    let clock = 1_000;
    const { pool, created } = makePool({ maxChildren: 1, now: () => clock });
    pool.start();
    const task = pool.runTask('upload-1');
    created[0].ready();
    clock = 90_000;
    created[0].crash(1);
    await expect(task).rejects.toBeInstanceOf(ConversionChildCrashedError);

    expect(pool.describe().uploadRuns).toEqual([]);
  });

  it('logs how long a finished upload task waited and ran', async () => {
    let clock = 1_000;
    const { pool, created, logs } = makePool({
      maxChildren: 1,
      now: () => clock,
    });
    pool.start();
    const task = pool.runTask('upload-1');
    clock = 3_000;
    created[0].ready();
    clock = 45_000;
    created[0].result(1, 'done');
    await task;

    expect(taskLines(logs)).toEqual([
      '[conversion-pool] task lane=upload outcome=ok run_ms=42000 wait_ms=2000',
    ]);
  });

  it('logs a failed background task with its lane and outcome', async () => {
    let clock = 1_000;
    const { pool, created, logs } = makePool({
      maxChildren: 2,
      now: () => clock,
    });
    pool.start();
    const task = pool.runTask('notion-a', undefined, {
      kind: 'background',
      owner: 'a',
    });
    created[0].ready();
    clock = 6_000;
    created[0].failTask(1, { name: 'Error', message: 'boom' });
    await expect(task).rejects.toThrow('boom');

    expect(taskLines(logs)).toEqual([
      '[conversion-pool] task lane=background outcome=error run_ms=5000 wait_ms=0',
    ]);
  });

  it('logs a task whose child crashed with how long it had run', async () => {
    let clock = 1_000;
    const { pool, created, logs } = makePool({
      maxChildren: 1,
      now: () => clock,
    });
    pool.start();
    const task = pool.runTask('upload-1');
    created[0].ready();
    clock = 90_000;
    created[0].crash(1);
    await expect(task).rejects.toBeInstanceOf(ConversionChildCrashedError);

    expect(taskLines(logs)).toEqual([
      '[conversion-pool] task lane=upload outcome=crashed run_ms=89000 wait_ms=0',
    ]);
  });

  it('logs a crashed task once even when its result arrives afterwards', async () => {
    const { pool, created, logs } = makePool({
      maxChildren: 1,
      now: () => 1_000,
    });
    pool.start();
    const task = pool.runTask('upload-1');
    created[0].ready();
    created[0].crash(1);
    await expect(task).rejects.toBeInstanceOf(ConversionChildCrashedError);
    created[0].result(1, 'late');

    expect(taskLines(logs)).toEqual([
      '[conversion-pool] task lane=upload outcome=crashed run_ms=0 wait_ms=0',
    ]);
  });

  it('logs a task the drain deadline cut off, with how long it had run', async () => {
    let clock = 1_000;
    const { pool, created, timers, logs } = makePool({
      maxChildren: 1,
      now: () => clock,
    });
    pool.start();
    const task = pool.runTask('upload-1');
    created[0].ready();
    clock = 301_000;
    const done = pool.shutdown(1_000);
    timers.fireTimeouts();
    await expect(task).rejects.toThrow('Terminating worker thread');
    await done;

    expect(taskLines(logs)).toEqual([
      '[conversion-pool] task lane=upload outcome=terminated run_ms=300000 wait_ms=0',
    ]);
  });

  it('logs nothing for a task still queued when the drain deadline passes', async () => {
    const { pool, created, timers, logs } = makePool({
      maxChildren: 1,
      now: () => 1_000,
    });
    pool.start();
    const running = pool.runTask('upload-1');
    const queued = pool.runTask('upload-2');
    created[0].ready();
    const done = pool.shutdown(1_000);
    timers.fireTimeouts();
    await expect(running).rejects.toThrow('Terminating worker thread');
    await expect(queued).rejects.toThrow('Terminating worker thread');
    await done;

    expect(taskLines(logs)).toEqual([
      '[conversion-pool] task lane=upload outcome=terminated run_ms=0 wait_ms=0',
    ]);
  });

  it('logs a task that finished once, when its child crashes afterwards', async () => {
    const { pool, created, logs } = makePool({
      maxChildren: 1,
      now: () => 1_000,
    });
    pool.start();
    const task = pool.runTask('upload-1');
    created[0].ready();
    created[0].result(1, 'done');
    await task;
    created[0].crash(1);

    expect(taskLines(logs)).toEqual([
      '[conversion-pool] task lane=upload outcome=ok run_ms=0 wait_ms=0',
    ]);
  });

  it('logs a task whose child emits an error event as crashed', async () => {
    let clock = 1_000;
    const { pool, created, logs } = makePool({
      maxChildren: 1,
      now: () => clock,
    });
    pool.start();
    const task = pool.runTask('upload-1');
    created[0].ready();
    clock = 4_000;
    created[0].emit('error', new Error('channel closed'));
    await expect(task).rejects.toBeInstanceOf(ConversionChildCrashedError);

    expect(taskLines(logs)).toEqual([
      '[conversion-pool] task lane=upload outcome=crashed run_ms=3000 wait_ms=0',
    ]);
  });

  it('times a task handed out during a drain from that hand-out, not from when it queued', async () => {
    let clock = 1_000;
    const { pool, created, logs } = makePool({
      maxChildren: 1,
      now: () => clock,
    });
    pool.start();
    const first = pool.runTask('upload-1');
    const second = pool.runTask('upload-2');
    created[0].ready();
    const done = pool.shutdown();
    clock = 5_000;
    created[0].result(1, 'r1');
    await first;
    clock = 7_000;

    expect(pool.describe().uploadRuns).toEqual([
      { taskId: 2, pid: created[0].pid, runMs: 2_000 },
    ]);

    clock = 12_000;
    created[0].result(2, 'r2');
    await second;
    await done;

    expect(taskLines(logs)).toEqual([
      '[conversion-pool] task lane=upload outcome=ok run_ms=4000 wait_ms=0',
      '[conversion-pool] task lane=upload outcome=ok run_ms=7000 wait_ms=4000',
    ]);
  });

  it('lists no running tasks once the drain deadline has cut them off', async () => {
    const { pool, created, timers } = makePool({ maxChildren: 1 });
    pool.start();
    const notion = pool.runTask('notion-a', undefined, {
      kind: 'background',
      owner: 'a',
    });
    created[0].ready();
    expect(pool.describe().backgroundRuns).toHaveLength(1);
    const done = pool.shutdown(1_000);
    timers.fireTimeouts();
    await expect(notion).rejects.toThrow('Terminating worker thread');
    await done;

    expect(pool.describe()).toMatchObject({
      uploadRuns: [],
      backgroundRuns: [],
    });
  });

  it('describe reports no wait when no upload is queued', () => {
    const { pool } = makePool({ now: () => 5_000 });
    pool.start();
    pool.runTask('notion-a', undefined, { kind: 'background', owner: 'a' });

    expect(pool.describe().oldestInteractiveWaitMs).toBe(0);
  });

  it('describe reports queue, children and summed RSS', () => {
    const { pool, created } = makePool();
    pool.start();
    pool.runTask('a');
    created[0].ready();
    created[0].heartbeat({
      rss: 200 * 1024 * 1024,
      heapTotal: 0,
      heapUsed: 0,
      external: 0,
      arrayBuffers: 0,
    });
    const snapshot = pool.describe();
    expect(snapshot).toMatchObject({
      queueSize: 0,
      threads: 1,
      children: 1,
      childrenRssMb: 200,
    });
    expect(snapshot.utilization).toBe(1);
  });
});

describe('ConversionProcessPool upload run limit', () => {
  function clockedPool() {
    const clock = { at: 1_000 };
    const ctx = makePool({ maxChildren: 1, now: () => clock.at });
    ctx.pool.start();
    return { ...ctx, clock };
  }

  it('is 14 minutes', () => {
    expect(UPLOAD_RUN_LIMIT_MS).toBe(14 * 60 * 1000);
  });

  it('stops an upload before the proxy gives up on the browser waiting for it', () => {
    const script = fs.readFileSync(
      path.join(__dirname, '../../scripts/deploy-blue-green.sh'),
      'utf8'
    );
    const proxySeconds =
      /UPLOAD_PROXY_TIMEOUT_SECONDS="\$\{UPLOAD_PROXY_TIMEOUT_SECONDS:-(\d+)\}"/.exec(
        script
      )?.[1];

    expect(proxySeconds).toBe('900');
    const timeToAnswerMs = 30_000;
    expect(UPLOAD_RUN_LIMIT_MS + timeToAnswerMs).toBeLessThan(
      Number(proxySeconds) * 1000
    );
  });

  it('kills the process group of an upload that has run for 14 minutes and fails it', async () => {
    const { pool, created, timers, warns, logs, killGroupFn, clock } =
      clockedPool();
    const task = pool.runTask('upload-1');
    const failure = task.catch((error: unknown) => error);
    created[0].ready();

    clock.at += UPLOAD_RUN_LIMIT_MS;
    timers.tickIntervals();

    const error = await failure;
    expect(error).toBeInstanceOf(ConversionTimedOutError);
    expect(error).toMatchObject({ code: 'WORKER_TIMEOUT' });
    expect(killGroupFn).toHaveBeenCalledWith(created[0].pid, 'SIGKILL');
    expect(created[0].killed).toBe('SIGKILL');
    expect(warns).toEqual([
      `[conversion-pool] run-limit pid=${created[0].pid} lane=upload run_ms=840000 limit_ms=840000, killing it`,
    ]);
    expect(taskLines(logs)).toEqual([
      '[conversion-pool] task lane=upload outcome=terminated run_ms=840000 wait_ms=0',
    ]);
  });

  it('hands the next queued upload to a replacement child', async () => {
    const { pool, created, timers, clock } = clockedPool();
    pool.runTask('upload-1').catch(() => {});
    const second = pool.runTask('upload-2');
    created[0].ready();

    clock.at += UPLOAD_RUN_LIMIT_MS;
    timers.tickIntervals();

    expect(created).toHaveLength(2);
    created[1].ready();
    created[1].result(2, 'r2');
    await expect(second).resolves.toBe('r2');
  });

  it('leaves an upload running just under the limit', () => {
    const { pool, created, timers, killGroupFn, clock } = clockedPool();
    pool.runTask('upload-1');
    created[0].ready();

    clock.at += UPLOAD_RUN_LIMIT_MS - 1;
    timers.tickIntervals();

    expect(killGroupFn).not.toHaveBeenCalled();
    expect(pool.describe().uploadRuns).toHaveLength(1);
  });

  it('counts from run start, not from when the upload queued', () => {
    const { pool, created, timers, killGroupFn, clock } = clockedPool();
    pool.runTask('upload-1');

    clock.at += UPLOAD_RUN_LIMIT_MS;
    created[0].ready();
    clock.at += 60_000;
    timers.tickIntervals();

    expect(killGroupFn).not.toHaveBeenCalled();
    expect(pool.describe().uploadRuns).toHaveLength(1);
  });

  it('sets no limit on a background conversion', () => {
    const { pool, created, timers, killGroupFn, clock } = clockedPool();
    pool.runTask('notion-a', undefined, { kind: 'background', owner: 'a' });
    created[0].ready();

    clock.at += 12 * UPLOAD_RUN_LIMIT_MS;
    timers.tickIntervals();

    expect(killGroupFn).not.toHaveBeenCalled();
    expect(pool.describe().backgroundRuns).toHaveLength(1);
  });
});

describe('ConversionProcessPool run limit of its own for one task', () => {
  const OWN_LIMIT_MS = 30_000;

  function clockedPool(maxChildren = 1) {
    const clock = { at: 1_000 };
    const ctx = makePool({ maxChildren, now: () => clock.at });
    ctx.pool.start();
    return { ...ctx, clock };
  }

  it('kills the process group of a task that has run for its own limit and fails it as timed out', async () => {
    const { pool, created, timers, warns, killGroupFn, clock } = clockedPool();
    const failure = pool
      .runTask('chat-1', undefined, undefined, OWN_LIMIT_MS)
      .catch((error: unknown) => error);
    created[0].ready();

    clock.at += OWN_LIMIT_MS;
    timers.tickIntervals();

    const error = await failure;
    expect(error).toBeInstanceOf(ConversionTimedOutError);
    expect(killGroupFn).toHaveBeenCalledWith(created[0].pid, 'SIGKILL');
    expect(warns).toEqual([
      `[conversion-pool] run-limit pid=${created[0].pid} lane=upload run_ms=30000 limit_ms=30000, killing it`,
    ]);
  });

  it('leaves a task running just under its own limit', () => {
    const { pool, created, timers, killGroupFn, clock } = clockedPool();
    pool.runTask('chat-1', undefined, undefined, OWN_LIMIT_MS);
    created[0].ready();

    clock.at += OWN_LIMIT_MS - 1;
    timers.tickIntervals();

    expect(killGroupFn).not.toHaveBeenCalled();
    expect(pool.describe().uploadRuns).toHaveLength(1);
  });

  it('keeps the 14-minute limit for an upload running beside a task with its own limit', async () => {
    const { pool, created, timers, killGroupFn, clock } = clockedPool(2);
    const upload = pool.runTask('upload-1').catch((error: unknown) => error);
    pool.runTask('chat-1', undefined, undefined, OWN_LIMIT_MS).catch(() => {});
    created[0].ready();
    created[1].ready();

    clock.at += OWN_LIMIT_MS;
    timers.tickIntervals();

    expect(killGroupFn.mock.calls).toEqual([[created[1].pid, 'SIGKILL']]);
    expect(pool.describe().uploadRuns).toHaveLength(1);

    clock.at += UPLOAD_RUN_LIMIT_MS - OWN_LIMIT_MS - 1;
    timers.tickIntervals();
    expect(killGroupFn).toHaveBeenCalledTimes(1);

    clock.at += 1;
    timers.tickIntervals();
    expect(await upload).toBeInstanceOf(ConversionTimedOutError);
    expect(killGroupFn).toHaveBeenLastCalledWith(created[0].pid, 'SIGKILL');
  });

  it('fails a task with its own limit that waited that long in the queue, without killing a child', async () => {
    const { pool, created, timers, warns, killGroupFn, clock } = clockedPool();
    pool.runTask('upload-1');
    const queued = pool
      .runTask('chat-1', undefined, undefined, OWN_LIMIT_MS)
      .catch((error: unknown) => error);
    created[0].ready();

    clock.at += OWN_LIMIT_MS;
    timers.tickIntervals();

    expect(await queued).toMatchObject(
      new ConversionQueueRefusedError('queue_wait', OWN_LIMIT_MS)
    );
    expect(killGroupFn).not.toHaveBeenCalled();
    expect(pool.describe()).toMatchObject({ queueSize: 0 });
    expect(pool.describe().uploadRuns).toHaveLength(1);
    expect(warns).toEqual([
      '[conversion-pool] queue-wait lane=upload wait_ms=30000 limit_ms=30000, refused before it ran',
    ]);
  });

  it('leaves a queued upload without a limit of its own waiting', () => {
    const { pool, created, timers, clock } = clockedPool();
    pool.runTask('upload-1');
    pool.runTask('upload-2');
    created[0].ready();

    clock.at += UPLOAD_RUN_LIMIT_MS - 1;
    timers.tickIntervals();

    expect(pool.describe()).toMatchObject({ queueSize: 1 });
  });
});

describe('ConversionProcessPool chat Word slot', () => {
  const MB = 1024 * 1024;

  const tasksSentTo = (child: FakeChild) =>
    child.sent
      .filter((m) => m.kind === 'task')
      .map((m) => (m as { taskId: number }).taskId);

  const childOf = (children: FakeChild[], taskId: number) =>
    children.find((child) => tasksSentTo(child).includes(taskId));

  const dispatchedIds = (children: FakeChild[]) =>
    children.flatMap(tasksSentTo).sort((a, b) => a - b);

  const chatDocx = (owner: string) => ({
    kind: 'chat-docx' as const,
    owner,
  });

  const background = (owner: string) => ({
    kind: 'background' as const,
    owner,
  });

  const readyAll = (children: FakeChild[]) =>
    children.forEach((child) => child.ready());

  const chatPool = (overrides: Partial<ProcessPoolDeps> = {}) =>
    makePool({ readChildRss: () => 200 * MB, ...overrides });

  const clockedChatPool = (overrides: Partial<ProcessPoolDeps> = {}) => {
    const clock = { at: 1_000 };
    const ctx = chatPool({ now: () => clock.at, ...overrides });
    ctx.pool.start();
    return { ...ctx, clock };
  };

  const lastOf = (children: FakeChild[]) => children[children.length - 1];

  const finishChatTask = (children: FakeChild[], taskId: number) => {
    const child = childOf(children, taskId)!;
    child.result(taskId, '<p>done</p>');
    child.crash(0);
    lastOf(children).ready();
  };

  it('dispatches every upload to the shared children while a chat Word task runs', () => {
    const { pool, created } = chatPool({ maxChildren: 6 });
    pool.start();
    pool.runTask('chat-a', undefined, chatDocx('a'));
    for (let n = 1; n <= 6; n += 1) pool.runTask(`upload-${n}`);
    readyAll(created);

    expect(created).toHaveLength(7);
    expect(dispatchedIds(created)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(pool.describe()).toMatchObject({
      queueSize: 0,
      queuedInteractive: 0,
      busyChatDocx: 1,
    });
  });

  it('never queues an upload behind a chat Word task on a pool of one child', () => {
    const { pool, created } = chatPool({ maxChildren: 1 });
    pool.start();
    pool.runTask('chat-a', undefined, chatDocx('a'));
    pool.runTask('upload');
    readyAll(created);

    expect(dispatchedIds(created)).toEqual([1, 2]);
    expect(childOf(created, 1)).not.toBe(childOf(created, 2));
    expect(pool.describe()).toMatchObject({ queuedInteractive: 0 });
  });

  it('leaves the only warm child to the upload that queued after a chat Word task', () => {
    const { pool, created } = chatPool({ maxChildren: 2 });
    pool.start();
    const warm = created[0];
    warm.ready();

    pool.runTask('chat-a', undefined, chatDocx('a'));
    pool.runTask('upload');

    expect(tasksSentTo(warm)).toEqual([2]);
    expect(created).toHaveLength(2);
    created[1].ready();
    expect(tasksSentTo(created[1])).toEqual([1]);
  });

  it('runs a chat Word task at once while one owner fills every shared child with background work', () => {
    const { pool, created } = chatPool({ maxChildren: 1 });
    pool.start();
    for (let n = 1; n <= 4; n += 1) {
      pool.runTask(`notion-${n}`, undefined, background('a'));
    }
    pool.runTask('chat-b', undefined, chatDocx('b'));
    readyAll(created);

    expect(childOf(created, 5)).toBeDefined();
    expect(pool.describe()).toMatchObject({ busyBackground: 1 });
  });

  it('never hands the chat Word child a background task', async () => {
    const { pool, created } = chatPool({ maxChildren: 2 });
    pool.start();
    const chat = pool.runTask('chat-a', undefined, chatDocx('a'));
    pool.runTask('notion-1', undefined, background('a'));
    pool.runTask('notion-2', undefined, background('a'));
    readyAll(created);
    const chatChild = childOf(created, 1)!;

    chatChild.result(1, '<p>done</p>');
    await chat;

    expect(tasksSentTo(chatChild)).toEqual([1]);
    expect(chatChild.sentKinds()).toEqual(['task', 'retire']);
  });

  it('gives an upload a shared child while a chat Word task runs', () => {
    const { pool, created } = chatPool({ maxChildren: 2 });
    pool.start();
    pool.runTask('chat-a', undefined, chatDocx('a'));
    readyAll(created);

    pool.runTask('upload');

    expect(childOf(created, 2)).toBe(created[0]);
  });

  it('runs one chat Word task at a time across every owner', () => {
    const { pool, created } = chatPool({ maxChildren: 4 });
    pool.start();
    pool.runTask('chat-a', undefined, chatDocx('a'));
    pool.runTask('chat-b', undefined, chatDocx('b'));
    readyAll(created);

    expect(dispatchedIds(created)).toEqual([1]);
    expect(pool.describe()).toMatchObject({ queueSize: 1, busyChatDocx: 1 });
  });

  it('starts the next chat Word task in a fresh child once the last one has exited', async () => {
    const { pool, created } = chatPool({ maxChildren: 2 });
    pool.start();
    const first = pool.runTask('chat-a', undefined, chatDocx('a'));
    pool.runTask('chat-b', undefined, chatDocx('b'));
    readyAll(created);
    const firstChild = childOf(created, 1)!;

    firstChild.result(1, '<p>one</p>');
    await first;
    expect(created).toHaveLength(2);

    firstChild.crash(0);
    expect(created).toHaveLength(3);
    created[2].ready();
    expect(tasksSentTo(created[2])).toEqual([2]);
  });

  it('runs the queued chat Word task of another owner before a second one of the same owner', async () => {
    const { pool, created } = chatPool({ maxChildren: 2 });
    pool.start();
    const first = pool.runTask('chat-a-1', undefined, chatDocx('a'));
    pool.runTask('chat-a-2', undefined, chatDocx('a'));
    pool.runTask('chat-b-1', undefined, chatDocx('b'));
    readyAll(created);
    const firstChild = childOf(created, 1)!;

    firstChild.result(1, '<p>one</p>');
    await first;
    firstChild.crash(0);
    created[2].ready();

    expect(tasksSentTo(created[2])).toEqual([3]);
  });

  it('serves the owner served longest ago next, not only an owner other than the last', () => {
    const { pool, created } = chatPool({ maxChildren: 1 });
    pool.start();
    pool.runTask('chat-a-1', undefined, chatDocx('a'));
    pool.runTask('chat-a-2', undefined, chatDocx('a'));
    pool.runTask('chat-b-1', undefined, chatDocx('b'));
    pool.runTask('chat-c-1', undefined, chatDocx('c'));
    readyAll(created);

    finishChatTask(created, 1);
    finishChatTask(created, 3);
    finishChatTask(created, 4);

    expect(created.slice(1).flatMap(tasksSentTo)).toEqual([1, 3, 4, 2]);
  });

  it('lets an owner sending chat Word tasks back to back delay another owner by one task at most', () => {
    const { pool, created } = chatPool({ maxChildren: 1 });
    pool.start();
    pool.runTask('chat-a-1', undefined, chatDocx('a'));
    pool.runTask('chat-a-2', undefined, chatDocx('a'));
    pool.runTask('chat-b-1', undefined, chatDocx('b'));
    readyAll(created);

    finishChatTask(created, 1);
    pool.runTask('chat-a-3', undefined, chatDocx('a')).catch(() => {});

    expect(tasksSentTo(lastOf(created))).toEqual([3]);
  });

  it('refuses at once a chat Word task of an owner that already has one running and one waiting', async () => {
    const { pool, created, warns } = chatPool({ maxChildren: 1 });
    pool.start();
    pool.runTask('chat-a-1', undefined, chatDocx('a'));
    pool.runTask('chat-a-2', undefined, chatDocx('a'));
    readyAll(created);

    const third = pool
      .runTask('chat-a-3', undefined, chatDocx('a'))
      .catch((error: unknown) => error);
    pool.runTask('chat-b-1', undefined, chatDocx('b'));

    expect(await third).toMatchObject(
      new ConversionQueueRefusedError('owner_queue_full', 0)
    );
    expect(pool.describe()).toMatchObject({ queueSize: 2, busyChatDocx: 1 });
    expect(warns).toContain(
      '[conversion-pool] queue-full lane=chat-docx per_owner=2, refused before it ran'
    );
  });

  it('runs a chat Word task that waited longer than the 30 s run limit, but under the queue limit, behind other owners', async () => {
    const { pool, created, timers, clock } = clockedChatPool({
      maxChildren: 1,
    });
    pool.runTask('chat-a', undefined, chatDocx('a'), 30_000);
    pool.runTask('chat-b', undefined, chatDocx('b'), 30_000);
    const third = pool.runTask('chat-c', undefined, chatDocx('c'), 30_000);
    readyAll(created);

    clock.at += 29_000;
    timers.tickIntervals();
    finishChatTask(created, 1);
    clock.at += 16_000;
    timers.tickIntervals();
    clock.at += 13_000;
    finishChatTask(created, 2);
    timers.tickIntervals();

    expect(tasksSentTo(lastOf(created))).toEqual([3]);
    lastOf(created).result(3, '<p>c</p>');
    await expect(third).resolves.toBe('<p>c</p>');
  });

  it('refuses a chat Word task still waiting at the queue limit as a queue-wait refusal, not a run', async () => {
    const { pool, created, timers, clock, warns, logs } = clockedChatPool({
      maxChildren: 1,
    });
    pool.runTask('chat-a', undefined, chatDocx('a')).catch(() => {});
    const queued = pool
      .runTask('chat-b', undefined, chatDocx('b'), 30_000)
      .catch((error: unknown) => error);
    readyAll(created);

    clock.at += CHAT_DOCX_QUEUE_WAIT_LIMIT_MS - 1;
    timers.tickIntervals();
    expect(pool.describe()).toMatchObject({ queueSize: 1 });

    clock.at += 1;
    timers.tickIntervals();

    expect(await queued).toMatchObject(
      new ConversionQueueRefusedError(
        'queue_wait',
        CHAT_DOCX_QUEUE_WAIT_LIMIT_MS
      )
    );
    expect(warns).toContain(
      `[conversion-pool] queue-wait lane=chat-docx wait_ms=${CHAT_DOCX_QUEUE_WAIT_LIMIT_MS} limit_ms=${CHAT_DOCX_QUEUE_WAIT_LIMIT_MS}, refused before it ran`
    );
    expect(taskLines(logs)).toEqual([]);
  });

  describe('a spare chat Word task', () => {
    const SPARE_WAIT_MS = 5_000;
    const SPARE_RUN_MS = 10_000;

    const runSpare = (
      pool: ConversionProcessPool,
      payload = 'census',
      owner = 'census'
    ) =>
      pool
        .runSpareChatDocxTask(payload, owner, SPARE_RUN_MS, SPARE_WAIT_MS)
        .catch((error: unknown) => error);

    it('runs in an empty lane under its own run limit', async () => {
      const { pool, created, timers } = chatPool({ maxChildren: 1 });
      pool.start();
      const spare = runSpare(pool);
      readyAll(created);

      expect(tasksSentTo(lastOf(created))).toEqual([1]);
      expect(timers.timeoutMs()).toContain(SPARE_RUN_MS);
      lastOf(created).result(1, '<p>census</p>');
      expect(await spare).toBe('<p>census</p>');
    });

    it('is refused at once, without queueing, while a chat Word task runs', async () => {
      const { pool, created } = chatPool({ maxChildren: 1 });
      pool.start();
      pool.runTask('chat-a', undefined, chatDocx('a'));
      readyAll(created);

      expect(await runSpare(pool)).toMatchObject(
        new ConversionQueueRefusedError('lane_busy', 0)
      );
      expect(pool.describe()).toMatchObject({ queueSize: 0, busyChatDocx: 1 });
    });

    it('is refused at once while a chat Word task waits for the child', async () => {
      const { pool } = chatPool({ maxChildren: 1 });
      pool.start();
      pool.runTask('chat-a', undefined, chatDocx('a'));

      expect(await runSpare(pool)).toMatchObject(
        new ConversionQueueRefusedError('lane_busy', 0)
      );
      expect(pool.describe()).toMatchObject({ queueSize: 1 });
    });

    it('is refused at once while another spare task holds the lane, whatever its owner', async () => {
      const { pool, created } = chatPool({ maxChildren: 1 });
      pool.start();
      runSpare(pool, 'census-1', 'census');
      readyAll(created);

      expect(await runSpare(pool, 'census-2', 'other')).toMatchObject(
        new ConversionQueueRefusedError('lane_busy', 0)
      );
    });

    it('lets a chat Word task that queues after it run first', async () => {
      const { pool, created } = chatPool({ maxChildren: 1 });
      pool.start();
      const spare = runSpare(pool);
      const chat = pool.runTask('chat-a', undefined, chatDocx('a'));
      readyAll(created);

      expect(tasksSentTo(lastOf(created))).toEqual([2]);
      finishChatTask(created, 2);
      await chat;
      expect(tasksSentTo(lastOf(created))).toEqual([1]);
      lastOf(created).result(1, '<p>census</p>');
      expect(await spare).toBe('<p>census</p>');
    });

    it('is refused once it has waited its own queue limit, not the chat limit', async () => {
      const { pool, created, timers, warns, logs } = chatPool({
        maxChildren: 1,
      });
      pool.start();
      const spare = runSpare(pool);
      pool.runTask('chat-a', undefined, chatDocx('a'));
      readyAll(created);

      timers.fireTimeoutsOf(SPARE_WAIT_MS);

      const refusal = await spare;
      expect(refusal).toBeInstanceOf(ConversionQueueRefusedError);
      expect(refusal).toMatchObject({ reason: 'queue_wait' });
      expect(pool.describe()).toMatchObject({ queueSize: 0, busyChatDocx: 1 });
      expect(warns).toContain(
        `[conversion-pool] queue-wait lane=chat-docx spare limit_ms=${SPARE_WAIT_MS}, refused before it ran`
      );
      expect(taskLines(logs)).toEqual([]);
    });

    it('keeps running once dispatched when its queue limit passes', async () => {
      const { pool, created, timers } = chatPool({ maxChildren: 1 });
      pool.start();
      const spare = runSpare(pool);
      readyAll(created);

      expect(timers.timeoutMs()).not.toContain(SPARE_WAIT_MS);
      lastOf(created).result(1, '<p>census</p>');
      expect(await spare).toBe('<p>census</p>');
    });
  });

  it('kills the chat Word child without sending the task when its starting RSS cannot be read', async () => {
    const { pool, created, killGroupFn } = chatPool({
      maxChildren: 1,
      readChildRss: () => null,
    });
    pool.start();
    const task = pool
      .runTask('chat-a', undefined, chatDocx('a'))
      .catch((error: unknown) => error);
    const chatChild = created[1];
    readyAll(created);

    expect(await task).toBeInstanceOf(ConversionChildCrashedError);
    expect(tasksSentTo(chatChild)).toEqual([]);
    expect(killGroupFn).toHaveBeenCalledWith(chatChild.pid, 'SIGKILL');
  });

  it.each([
    ['reads nothing', null],
    ['does not parse', Number.NaN],
  ])(
    'kills the chat Word child when an RSS poll %s',
    async (_case, unreadable) => {
      let reading: number | null = 200 * MB;
      const { pool, created, timers, killGroupFn } = chatPool({
        maxChildren: 1,
        readChildRss: () => reading,
      });
      pool.start();
      const task = pool
        .runTask('chat-a', undefined, chatDocx('a'))
        .catch((error: unknown) => error);
      const chatChild = created[1];
      readyAll(created);

      reading = unreadable;
      timers.tickIntervals();

      expect(await task).toBeInstanceOf(ConversionChildCrashedError);
      expect(killGroupFn).toHaveBeenCalledWith(chatChild.pid, 'SIGKILL');
    }
  );

  it('refuses a chat Word task forked into a child with no pid', async () => {
    let forks = 0;
    const pidless: FakeChild[] = [];
    const { pool } = chatPool({
      maxChildren: 1,
      forkFn: () => {
        forks += 1;
        const child = new FakeChild(5000 + forks);
        if (forks === 2) {
          Object.defineProperty(child, 'pid', { value: undefined });
          pidless.push(child);
        }
        return child as unknown as PooledChild;
      },
    });
    pool.start();
    const task = pool
      .runTask('chat-a', undefined, chatDocx('a'))
      .catch((error: unknown) => error);
    pidless[0].ready();

    expect(await task).toBeInstanceOf(ConversionChildCrashedError);
    expect(tasksSentTo(pidless[0])).toEqual([]);
    expect(pidless[0].killed).toBe('SIGKILL');
  });

  it('forks a fresh chat Word child when the last one exits before it is ready, and refuses the task once its queue wait passes', async () => {
    const { pool, created, timers, clock } = clockedChatPool({
      maxChildren: 1,
    });
    const task = pool
      .runTask('chat-a', undefined, chatDocx('a'), 30_000)
      .catch((error: unknown) => error);
    created[1].crash(1);

    expect(created).toHaveLength(3);

    clock.at += CHAT_DOCX_QUEUE_WAIT_LIMIT_MS;
    timers.tickIntervals();
    expect(await task).toBeInstanceOf(ConversionQueueRefusedError);

    created[2].ready();
    expect(created[2].sentKinds()).toEqual(['retire']);
  });

  it('waits for a running chat Word task during a drain, then retires its child instead of handing it the next chat task', async () => {
    const { pool, created } = chatPool({ maxChildren: 1 });
    pool.start();
    const first = pool.runTask('chat-a', undefined, chatDocx('a'));
    const second = pool.runTask('chat-b', undefined, chatDocx('b'));
    readyAll(created);
    const chatChild = created[1];
    let drained = false;
    const drain = pool.shutdown().then(() => {
      drained = true;
    });
    await Promise.resolve();

    expect(drained).toBe(false);
    expect(chatChild.sentKinds()).toEqual(['task']);

    chatChild.result(1, '<p>a</p>');
    await first;
    expect(chatChild.sentKinds()).toEqual(['task', 'retire']);
    expect(drained).toBe(false);

    chatChild.crash(0);
    lastOf(created).ready();
    lastOf(created).result(2, '<p>b</p>');
    await second;
    await drain;

    expect(drained).toBe(true);
    expect(lastOf(created).sentKinds()).toEqual(['task', 'retire']);
  });

  it('rejects the running chat Word task on a drain timeout and stops its run limit and RSS poll', async () => {
    const { pool, created, timers } = chatPool({ maxChildren: 1 });
    pool.start();
    const task = pool
      .runTask('chat-a', undefined, chatDocx('a'), 30_000)
      .catch((error: unknown) => error);
    readyAll(created);
    expect(timers.intervalMs()).toContain(200);

    const drain = pool.shutdown(5_000);
    timers.fireTimeoutsOf(5_000);
    await drain;

    expect(isWorkerTerminationError(await task)).toBe(true);
    expect(timers.intervalMs()).not.toContain(200);
    expect(timers.timeoutMs()).not.toContain(30_000);
  });

  it('logs a chat Word task under its own lane', async () => {
    const { pool, created, logs } = chatPool({
      maxChildren: 2,
      now: () => 1_000,
    });
    pool.start();
    const task = pool.runTask('chat-a', undefined, chatDocx('a'));
    readyAll(created);
    childOf(created, 1)!.result(1, '<p>done</p>');
    await task;

    expect(taskLines(logs)).toEqual([
      '[conversion-pool] task lane=chat-docx outcome=ok run_ms=0 wait_ms=0',
    ]);
  });

  it('kills the chat Word child from the parent once its RSS passes the headroom', async () => {
    const rss = new Map<number, number>();
    const { pool, created, timers, warns, killGroupFn } = makePool({
      maxChildren: 1,
      chatDocxRssHeadroomBytes: 64 * MB,
      readChildRss: (pid) => rss.get(pid) ?? null,
    });
    pool.start();
    const task = pool
      .runTask('chat-a', undefined, chatDocx('a'))
      .catch((error: unknown) => error);
    const chatChild = created[1];
    rss.set(chatChild.pid, 200 * MB);
    readyAll(created);

    rss.set(chatChild.pid, 200 * MB + 64 * MB);
    timers.tickIntervals();
    expect(killGroupFn).not.toHaveBeenCalled();

    rss.set(chatChild.pid, 200 * MB + 64 * MB + 1);
    timers.tickIntervals();

    expect(killGroupFn).toHaveBeenCalledWith(chatChild.pid, 'SIGKILL');
    expect(await task).toBeInstanceOf(ConversionChildCrashedError);
    expect(warns).toContain(
      `[conversion-pool] rss-headroom pid=${chatChild.pid} lane=chat-docx rss_mb=264 start_rss_mb=200 headroom_mb=64, killing it`
    );
  });

  it('polls the chat Word child every 200 ms', () => {
    const { pool, created, timers } = chatPool({ maxChildren: 1 });
    pool.start();
    pool.runTask('chat-a', undefined, chatDocx('a'));
    readyAll(created);

    expect(timers.intervalMs()).toContain(200);
  });

  it('stops polling the chat Word child once its task has finished', async () => {
    const { pool, created, timers } = makePool({
      maxChildren: 1,
      readChildRss: () => 0,
    });
    pool.start();
    const task = pool.runTask('chat-a', undefined, chatDocx('a'));
    readyAll(created);
    created[1].result(1, '<p>done</p>');
    await task;

    expect(timers.intervalMs()).not.toContain(200);
  });

  it('kills a chat Word child at its run limit from a timer of its own, between maintenance ticks', async () => {
    const { pool, created, timers, killGroupFn } = chatPool({
      maxChildren: 1,
    });
    pool.start();
    const task = pool
      .runTask('chat-a', undefined, chatDocx('a'), 30_000)
      .catch((error: unknown) => error);
    readyAll(created);

    expect(timers.timeoutMs()).toEqual([30_000]);
    timers.fireTimeouts();

    expect(await task).toBeInstanceOf(ConversionTimedOutError);
    expect(killGroupFn).toHaveBeenCalledWith(created[1].pid, 'SIGKILL');
  });
});

describe('ConversionProcessPool Notion hold relay', () => {
  const KEY = 'c'.repeat(64);

  function relayPool() {
    const notionCooldowns = new NotionTokenCooldowns();
    const made = makePool({ maxChildren: 3, notionCooldowns });
    made.pool.start();
    made.pool.runTask('a');
    made.pool.runTask('b');
    made.pool.runTask('c');
    made.created.forEach((child) => child.ready());
    return { ...made, notionCooldowns };
  }

  const holdsSentTo = (child: FakeChild) =>
    child.sent.filter((message) => message.kind === 'notion-hold');

  it('applies a child hold in the parent and forwards it to every other child', () => {
    const { created, notionCooldowns } = relayPool();
    const deadline = Date.now() + 20_000;

    created[0].emit('message', { kind: 'notion-hold', key: KEY, deadline });

    expect(notionCooldowns.liveHolds()).toEqual([{ key: KEY, deadline }]);
    expect(holdsSentTo(created[0])).toEqual([]);
    expect(holdsSentTo(created[1])).toEqual([
      { kind: 'notion-hold', key: KEY, deadline },
    ]);
    expect(holdsSentTo(created[2])).toEqual([
      { kind: 'notion-hold', key: KEY, deadline },
    ]);
  });

  it('sends a hold set in the parent to every child, hashed', () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { created, notionCooldowns } = relayPool();

    notionCooldowns.forToken('secret_abc123').holdFor(20_000, '[test]');

    for (const child of created) {
      expect(holdsSentTo(child)).toEqual([
        {
          kind: 'notion-hold',
          key: expect.stringMatching(/^[0-9a-f]{64}$/),
          deadline: expect.any(Number),
        },
      ]);
    }
    expect(JSON.stringify(created.map((child) => child.sent))).not.toContain(
      'secret_abc123'
    );
    vi.restoreAllMocks();
  });

  it.each([
    [
      'a raw token as key',
      { kind: 'notion-hold', key: 'secret_abc', deadline: Date.now() + 5_000 },
    ],
    ['a NaN deadline', { kind: 'notion-hold', key: KEY, deadline: Number.NaN }],
    ['a past deadline', { kind: 'notion-hold', key: KEY, deadline: 1 }],
    ['no deadline', { kind: 'notion-hold', key: KEY }],
  ])('drops a hold with %s and forwards nothing', (_label, message) => {
    const { created, notionCooldowns } = relayPool();

    created[0].emit('message', message);

    expect(notionCooldowns.size).toBe(0);
    expect(created.flatMap(holdsSentTo)).toEqual([]);
  });

  it('caps a forwarded deadline at one minute', () => {
    const { created } = relayPool();
    const sentAt = Date.now();

    created[0].emit('message', {
      kind: 'notion-hold',
      key: KEY,
      deadline: sentAt + 3_600_000,
    });
    const relayedBy = Date.now();

    const [forwarded] = holdsSentTo(created[1]) as Array<{ deadline: number }>;
    expect(forwarded.deadline).toBeGreaterThanOrEqual(sentAt + 60_000);
    expect(forwarded.deadline).toBeLessThanOrEqual(relayedBy + 60_000);
  });

  it('does not forward a hold that is no later than the one the parent has', () => {
    const { created } = relayPool();
    const deadline = Date.now() + 20_000;
    created[0].emit('message', { kind: 'notion-hold', key: KEY, deadline });

    created[1].emit('message', {
      kind: 'notion-hold',
      key: KEY,
      deadline: deadline - 1_000,
    });

    expect(holdsSentTo(created[0])).toEqual([]);
    expect(holdsSentTo(created[2])).toHaveLength(1);
  });

  it('gives a child that starts during a hold the holds still running', () => {
    const notionCooldowns = new NotionTokenCooldowns();
    const deadline = Date.now() + 20_000;
    notionCooldowns.applyRelayedHold({ key: KEY, deadline });
    const { pool, created } = makePool({ notionCooldowns });

    pool.start();
    created[0].ready();

    expect(holdsSentTo(created[0])).toEqual([
      { kind: 'notion-hold', key: KEY, deadline },
    ]);
  });

  it('relays nothing when the pool has no cooldown registry', () => {
    const { pool, created } = makePool({ maxChildren: 2 });
    pool.start();
    pool.runTask('a');
    pool.runTask('b');
    created.forEach((child) => child.ready());

    created[0].emit('message', {
      kind: 'notion-hold',
      key: KEY,
      deadline: Date.now() + 5_000,
    });

    expect(holdsSentTo(created[1])).toEqual([]);
  });
});

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));

describe('default chat RSS reader', () => {
  const execMock = vi.mocked(execFileSync);

  beforeEach(() => {
    execMock.mockReset();
  });

  it('is readProcRss on linux', () => {
    expect(defaultRssReader('linux')).toBe(readProcRss);
  });

  it('is the ps reader off linux', () => {
    expect(defaultRssReader('darwin')).toBe(readPsRss);
  });

  it('turns ps kilobytes into bytes with an argv array and a timeout', () => {
    execMock.mockReturnValue('  2048\n');
    expect(readPsRss(4321)).toBe(2048 * 1024);
    expect(execMock).toHaveBeenCalledWith(
      'ps',
      ['-o', 'rss=', '-p', '4321'],
      expect.objectContaining({ timeout: expect.any(Number) })
    );
  });

  it('returns null on non-numeric ps output', () => {
    execMock.mockReturnValue('garbage');
    expect(readPsRss(4321)).toBeNull();
  });

  it('returns null when ps throws', () => {
    execMock.mockImplementation(() => {
      throw new Error('ps failed');
    });
    expect(readPsRss(4321)).toBeNull();
  });

  it('returns null for an invalid pid without running ps', () => {
    expect(readPsRss(-1)).toBeNull();
    expect(readPsRss(1.5)).toBeNull();
    expect(execMock).not.toHaveBeenCalled();
  });
});
