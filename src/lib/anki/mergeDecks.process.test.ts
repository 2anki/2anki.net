import { vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

const fakes: FakeChild[] = [];
const spawnedArgs: string[][] = [];

class FakeChild extends EventEmitter {
  pid = 4343;
  closed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  stdout = new PassThrough();
  kill = vi.fn(() => true);
  finish(code: number | null, signal: NodeJS.Signals | null, lines: object[]) {
    for (const line of lines) this.stdout.write(`${JSON.stringify(line)}\n`);
    this.stdout.end();
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
    setImmediate(() => {
      this.closed = true;
      this.emit('close', code, signal);
    });
  }
}

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: vi.fn((_command: string, args: string[]) => {
      const child = new FakeChild();
      fakes.push(child);
      spawnedArgs.push(args);
      return child;
    }),
  };
});

import {
  MAX_WAITING_MERGES,
  MERGE_TIMEOUT_MS,
  MergeQueueFullError,
  mergeDecks,
} from './mergeDecks';

const SOURCES = [
  { path: '/spool/build-1/0.apkg', name: 'Biology' },
  { path: '/spool/build-1/1.apkg', name: 'Pharmacology' },
];

const BOTH_REFUSED = [
  { index: 0, status: 'refused', reason: 'no collection' },
  { index: 1, status: 'refused', reason: 'no collection' },
];

describe('mergeDecks process handling', () => {
  beforeEach(() => {
    fakes.length = 0;
    spawnedArgs.length = 0;
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(async () => {
    for (const child of fakes) {
      if (!child.closed) child.finish(null, 'SIGKILL', []);
    }
    await new Promise((resolve) => setImmediate(resolve));
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function started() {
    const done = mergeDecks('/spool/build-1/out.apkg', '2anki', SOURCES);
    done.catch(() => undefined);
    await vi.waitFor(() => expect(fakes).toHaveLength(1));
    return { child: fakes[0], done };
  }

  it('passes the output, parent and each source with its name to the script', async () => {
    const { child, done } = await started();
    child.finish(0, null, [
      { index: 0, status: 'merged', notes: 3, duplicates: 0 },
      { index: 1, status: 'merged', notes: 2, duplicates: 1 },
    ]);
    await done;

    expect(spawnedArgs[0].slice(1)).toEqual([
      '/spool/build-1/out.apkg',
      '2anki',
      '/spool/build-1/0.apkg',
      'Biology',
      '/spool/build-1/1.apkg',
      'Pharmacology',
    ]);
  });

  it('logs its duration under the python_merge tool name', async () => {
    const info = vi.mocked(console.info);
    const { child, done } = await started();
    child.finish(3, null, BOTH_REFUSED);
    await done;

    const toolLines = info.mock.calls
      .map((call) => String(call[0]))
      .filter((line) => line.startsWith('[tool]'));
    expect(toolLines).toEqual([
      expect.stringMatching(/^\[tool\] name=python_merge lane=none outcome=/),
    ]);
  });

  it('returns one result per source, refused ones included', async () => {
    const { child, done } = await started();
    child.finish(0, null, [
      { index: 0, status: 'merged', notes: 3, duplicates: 0 },
      { index: 1, status: 'refused', reason: 'collection has triggers' },
    ]);

    await expect(done).resolves.toEqual([
      { index: 0, status: 'merged', notes: 3, duplicates: 0 },
      { index: 1, status: 'refused', reason: 'collection has triggers' },
    ]);
  });

  it('returns the refusals when nothing could be combined', async () => {
    const { child, done } = await started();
    child.finish(3, null, BOTH_REFUSED);

    await expect(done).resolves.toEqual(BOTH_REFUSED);
  });

  it('rejects when the script crashes', async () => {
    const { child, done } = await started();
    child.finish(1, null, []);

    await expect(done).rejects.toThrow('merge_decks ended: 1');
  });

  it('rejects when the script prints fewer results than sources', async () => {
    const { child, done } = await started();
    child.finish(0, null, [
      { index: 0, status: 'merged', notes: 3, duplicates: 0 },
    ]);

    await expect(done).rejects.toThrow('unexpected result');
  });

  it('kills a run that goes past its timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { child, done } = await started();

    vi.advanceTimersByTime(MERGE_TIMEOUT_MS);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    child.finish(null, 'SIGKILL', []);

    await expect(done).rejects.toThrow('merge_decks ended: SIGKILL');
  });

  it('kills a run when its signal aborts', async () => {
    const deadline = new AbortController();
    const done = mergeDecks(
      '/spool/build-1/out.apkg',
      '2anki',
      SOURCES,
      deadline.signal
    );
    done.catch(() => undefined);
    await vi.waitFor(() => expect(fakes).toHaveLength(1));

    deadline.abort();
    expect(fakes[0].kill).toHaveBeenCalledWith('SIGKILL');
    fakes[0].finish(null, 'SIGKILL', []);

    await expect(done).rejects.toThrow('merge_decks ended: SIGKILL');
  });

  it('does not start Python for a run whose signal aborted while it waited', async () => {
    const running = mergeDecks('/spool/out.apkg', '2anki', SOURCES);
    running.catch(() => undefined);
    await vi.waitFor(() => expect(fakes).toHaveLength(1));
    const deadline = new AbortController();
    const waiting = mergeDecks(
      '/spool/out.apkg',
      '2anki',
      SOURCES,
      deadline.signal
    );
    waiting.catch(() => undefined);

    deadline.abort();
    fakes[0].finish(3, null, BOTH_REFUSED);

    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    await running;
    expect(fakes).toHaveLength(1);
  });

  it('refuses a run past the waiting cap without starting Python', async () => {
    const running = Array.from({ length: MAX_WAITING_MERGES }, () => {
      const run = mergeDecks('/spool/out.apkg', '2anki', SOURCES);
      run.catch(() => undefined);
      return run;
    });
    await vi.waitFor(() => expect(fakes).toHaveLength(1));

    await expect(
      mergeDecks('/spool/out.apkg', '2anki', SOURCES)
    ).rejects.toBeInstanceOf(MergeQueueFullError);

    fakes[0].finish(3, null, BOTH_REFUSED);
    await vi.waitFor(() => expect(fakes).toHaveLength(2));
    fakes[1].finish(3, null, BOTH_REFUSED);
    await Promise.all(running);
    expect(fakes).toHaveLength(2);
  });
});
