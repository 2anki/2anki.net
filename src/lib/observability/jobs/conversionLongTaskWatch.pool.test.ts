import { vi } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  LONG_UPLOAD_TASK_THRESHOLD_MS,
  scheduleConversionLongTaskWatch,
} from './conversionLongTaskWatch';
import {
  ConversionProcessPool,
  ForkFn,
  PooledChild,
} from '../../conversionProcessPool';
import type { ParentToChildMessage } from '../../conversionChildProtocol';

class FakeChild extends EventEmitter {
  connected = true;

  readonly sent: ParentToChildMessage[] = [];

  constructor(readonly pid: number) {
    super();
  }

  send(message: ParentToChildMessage): boolean {
    this.sent.push(message);
    return true;
  }

  kill(): boolean {
    this.connected = false;
    this.emit('exit', null, 'SIGKILL');
    return true;
  }

  disconnect(): void {
    this.connected = false;
  }

  taskIds(): number[] {
    return this.sent.flatMap((m) => (m.kind === 'task' ? [m.taskId] : []));
  }

  finish(taskId: number): void {
    this.emit('message', { kind: 'result', taskId, rssBytes: 0, value: null });
  }
}

const MINUTE = 60_000;

function setup(recycleTasks = 50) {
  const children: FakeChild[] = [];
  const forkFn: ForkFn = () => {
    const child = new FakeChild(2000 + children.length);
    children.push(child);
    return child as unknown as PooledChild;
  };
  const poolLogs: string[] = [];
  const pool = new ConversionProcessPool({
    forkFn,
    childModulePath: '/app/src/lib/conversionChild.js',
    childExecArgv: [],
    childEnv: {},
    maxChildren: 2,
    recycleTasks,
    retireRssBytes: 8_000_000_000,
    guardRssBytes: 16_000_000_000,
    readChildRss: () => null,
    killGroupFn: () => {},
    uploadRunLimitMs: Number.POSITIVE_INFINITY,
    log: (line) => poolLogs.push(line),
    warn: () => {},
  });
  pool.start();
  const watchLogs: string[] = [];
  const sendAlert = vi.fn().mockResolvedValue(undefined);
  const handle = scheduleConversionLongTaskWatch({
    samplePool: () => pool.describe(),
    sendAlert,
    processName: 'server-blue',
    log: (line) => watchLogs.push(line),
    setIntervalFn: setInterval,
  });
  const ready = (child: FakeChild) => child.emit('message', { kind: 'ready' });
  const longTaskLines = () =>
    watchLogs.filter((line) => line.includes('long-task lane='));
  return {
    pool,
    children,
    poolLogs,
    sendAlert,
    handle,
    ready,
    longTaskLines,
  };
}

describe('long-task watch over a real pool, upload lane', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-31T10:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('logs and emails once when an upload has held its child for 30 minutes', async () => {
    const ctx = setup();
    ctx.ready(ctx.children[0]);
    void ctx.pool.runTask({ type: 'upload' }).catch(() => {});

    await vi.advanceTimersByTimeAsync(LONG_UPLOAD_TASK_THRESHOLD_MS - MINUTE);
    expect(ctx.longTaskLines()).toEqual([]);

    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(ctx.longTaskLines()).toEqual([
      '[conversion-pool] long-task lane=upload tasks=1 longest_min=30',
    ]);
    expect(ctx.sendAlert).toHaveBeenCalledTimes(1);
    expect(ctx.sendAlert.mock.calls[0][0]).toBe(
      '[2anki] An upload conversion has run past 30 minutes'
    );
    clearInterval(ctx.handle);
  });

  it('stays at one alert through 64 minutes and the drain that cuts the run off', async () => {
    const ctx = setup();
    ctx.ready(ctx.children[0]);
    const run = ctx.pool.runTask({ type: 'upload' }).catch((error) => error);

    await vi.advanceTimersByTimeAsync(64 * MINUTE);
    expect(ctx.longTaskLines()).toHaveLength(1);
    expect(ctx.sendAlert).toHaveBeenCalledTimes(1);

    clearInterval(ctx.handle);
    void ctx.pool.shutdown(MINUTE);
    await vi.advanceTimersByTimeAsync(MINUTE);
    await run;

    expect(
      ctx.poolLogs.filter((line) => line.startsWith('[conversion-pool] task '))
    ).toEqual([
      '[conversion-pool] task lane=upload outcome=terminated run_ms=3900000 wait_ms=0',
    ]);
    expect(ctx.longTaskLines()).toHaveLength(1);
  });

  it('still alerts when the other child is recycled while the upload runs', async () => {
    const ctx = setup(1);
    ctx.ready(ctx.children[0]);
    void ctx.pool.runTask({ type: 'upload' }).catch(() => {});
    const short = ctx.pool.runTask({ type: 'upload' });
    ctx.ready(ctx.children[1]);
    const [shortId] = ctx.children[1].taskIds();

    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    ctx.children[1].finish(shortId);
    await short;
    expect(ctx.poolLogs.some((line) => line.includes('reason=tasks'))).toBe(
      true
    );

    await vi.advanceTimersByTimeAsync(25 * MINUTE);
    expect(ctx.longTaskLines()).toEqual([
      '[conversion-pool] long-task lane=upload tasks=1 longest_min=30',
    ]);
    expect(ctx.sendAlert).toHaveBeenCalledTimes(1);
    clearInterval(ctx.handle);
  });

  it('does not count a background task toward the upload threshold', async () => {
    const ctx = setup();
    ctx.ready(ctx.children[0]);
    void ctx.pool
      .runTask({ type: 'conversion' }, undefined, {
        kind: 'background',
        owner: '7',
      })
      .catch(() => {});

    await vi.advanceTimersByTimeAsync(64 * MINUTE);
    expect(ctx.longTaskLines()).toEqual([]);
    expect(ctx.sendAlert).not.toHaveBeenCalled();
    clearInterval(ctx.handle);
  });
});
