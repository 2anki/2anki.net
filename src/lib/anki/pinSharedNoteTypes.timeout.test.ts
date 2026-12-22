import { vi } from 'vitest';
import { EventEmitter } from 'node:events';

// A fake child and a captured timer, so the 20 second timeout can be fired by
// hand in a chosen order relative to the child's exit and close. Offline: no
// Python runs.
const fakes: FakeChild[] = [];

class FakeChild extends EventEmitter {
  pid = 4242;
  closed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  kill = vi.fn(() => true);
  exit(code: number | null, signal: NodeJS.Signals | null) {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
  }
  close(code: number | null, signal: NodeJS.Signals | null) {
    this.closed = true;
    this.emit('close', code, signal);
  }
}

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: vi.fn((...args: unknown[]) => {
      if (
        String(args[1] && (args[1] as string[])[0]).includes(
          'pin_shared_notetypes'
        )
      ) {
        const child = new FakeChild();
        fakes.push(child);
        return child;
      }
      return (actual.spawn as (...a: unknown[]) => unknown)(...args);
    }),
  };
});

import { pinSharedNoteTypes } from './pinSharedNoteTypes';

const PIN_TIMEOUT_MS = 20_000;

describe('pinSharedNoteTypes duration label around its timer', () => {
  let fireTimer: () => void;
  let info: ReturnType<typeof vi.spyOn>;
  const realSetTimeout = global.setTimeout;

  beforeEach(() => {
    fakes.length = 0;
    fireTimer = () => {
      throw new Error('timer was not armed');
    };
    info = vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(global, 'setTimeout').mockImplementation(((
      cb: () => void,
      ms?: number,
      ...rest: unknown[]
    ) => {
      if (ms === PIN_TIMEOUT_MS) {
        fireTimer = cb;
        return {} as NodeJS.Timeout;
      }
      return realSetTimeout(cb, ms, ...rest);
    }) as typeof setTimeout);
  });

  afterEach(async () => {
    // A test that failed before closing its child would leave the module's
    // one-at-a-time queue stuck for every later test in this file, so end any
    // child still open and let the queue drain.
    for (const child of fakes) {
      if (!child.closed) child.close(null, 'SIGKILL');
    }
    await new Promise((resolve) => setImmediate(resolve));
    vi.restoreAllMocks();
  });

  function toolLines(): string[] {
    return info.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .filter((l: string) => l.startsWith('[tool]'));
  }

  async function started() {
    const done = pinSharedNoteTypes(Buffer.from('not a real package'));
    done.catch(() => undefined);
    await vi.waitFor(() => expect(fakes).toHaveLength(1));
    return { child: fakes[0], done };
  }

  it('labels a run the timer kills while it is still running as a timeout', async () => {
    const { child, done } = await started();

    fireTimer();
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    child.exit(null, 'SIGKILL');
    child.close(null, 'SIGKILL');

    await expect(done).rejects.toThrow('pin_shared_notetypes ended: SIGKILL');
    expect(toolLines()).toEqual([
      expect.stringMatching(
        /^\[tool\] name=python_pin lane=none outcome=timeout run_ms=\d+ exit_ms=\d+$/
      ),
    ]);
  });

  it('does not label a run as a timeout when it exited before the timer fired but had not closed yet', async () => {
    const { child, done } = await started();

    child.exit(0, null);
    fireTimer();
    // The kill is the existing behaviour and is unchanged.
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    child.close(0, null);

    await done.catch(() => undefined);
    expect(toolLines()).toEqual([
      expect.stringMatching(
        /^\[tool\] name=python_pin lane=none outcome=ok run_ms=\d+ exit_ms=\d+$/
      ),
    ]);
  });

  it('does not label a run killed by a signal before the timer fired as a timeout', async () => {
    const { child, done } = await started();

    child.exit(null, 'SIGTERM');
    fireTimer();
    child.close(null, 'SIGTERM');

    await expect(done).rejects.toThrow('pin_shared_notetypes ended: SIGTERM');
    expect(toolLines()).toEqual([
      expect.stringMatching(
        /^\[tool\] name=python_pin lane=none outcome=failed run_ms=\d+ exit_ms=\d+$/
      ),
    ]);
  });
});
