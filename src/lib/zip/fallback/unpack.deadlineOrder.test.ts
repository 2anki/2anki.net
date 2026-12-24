import { vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A fake tar and a captured deadline timer, so the deadline can be fired by
// hand before or after the tool exits. Offline: nothing is spawned.
const DEADLINE_MS = 987_654;
const fakes: FakeTar[] = [];

class FakeTar extends EventEmitter {
  pid = 4243;
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  kill = vi.fn(() => true);
  exit(code: number | null, signal: NodeJS.Signals | null) {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
  }
  close(code: number | null, signal: NodeJS.Signals | null) {
    this.emit('close', code, signal);
  }
}

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: vi.fn((...args: unknown[]) => {
      if (args[0] === 'fake-tar-for-deadline-order') {
        const child = new FakeTar();
        fakes.push(child);
        return child;
      }
      return (actual.spawn as (...a: unknown[]) => unknown)(...args);
    }),
  };
});

import { unpack } from './unpack';
import { RECOVERY_TOO_LARGE_MESSAGE } from './ZipRecoveryTooLargeError';

describe('unpack duration label around its deadline', () => {
  let workspace: string;
  let fireDeadline: () => void;
  let info: ReturnType<typeof vi.spyOn>;
  const realSetTimeout = global.setTimeout;

  beforeEach(() => {
    fakes.length = 0;
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'unpack-order-'));
    fs.writeFileSync(
      path.join(workspace, 'upload-copy'),
      'the uploaded archive'
    );
    fireDeadline = () => {
      throw new Error('deadline timer was not armed');
    };
    info = vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(global, 'setTimeout').mockImplementation(((
      cb: () => void,
      ms?: number,
      ...rest: unknown[]
    ) => {
      if (ms === DEADLINE_MS) {
        fireDeadline = cb;
        return {} as NodeJS.Timeout;
      }
      return realSetTimeout(cb, ms, ...rest);
    }) as typeof setTimeout);
  });

  afterEach(async () => {
    // Let any run a failed test left open finish, then clean up.
    for (const child of fakes) child.close(null, 'SIGKILL');
    await new Promise((resolve) => setImmediate(resolve));
    vi.restoreAllMocks();
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  async function start() {
    const done = unpack(path.join(workspace, 'upload-copy'), workspace, {
      tarPath: 'fake-tar-for-deadline-order',
      maxBytes: 1_000_000,
      timeoutMs: DEADLINE_MS,
      checkIntervalMs: 1_000_000,
      killGraceMs: 1_000_000,
    });
    done.catch(() => undefined);
    await vi.waitFor(() => expect(fakes).toHaveLength(1));
    return { done };
  }

  function toolLines(): string[] {
    return info.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .filter((l: string) => l.startsWith('[tool]'));
  }

  it('labels a tool the deadline kills while it is still running as a timeout', async () => {
    const { done } = await start();
    const child = fakes[0];

    fireDeadline();
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    child.exit(null, 'SIGKILL');
    child.close(null, 'SIGKILL');

    await expect(done).rejects.toThrow(RECOVERY_TOO_LARGE_MESSAGE);
    expect(toolLines()).toEqual([
      expect.stringMatching(
        /^\[tool\] name=tar lane=none outcome=timeout run_ms=\d+ exit_ms=\d+$/
      ),
    ]);
  });

  it('does not label a tool as a timeout when it exited before the deadline but had not closed yet', async () => {
    const { done } = await start();
    const child = fakes[0];

    child.exit(0, null);
    fireDeadline();
    // The kill and the rejection are the existing behaviour and are unchanged.
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    child.close(0, null);

    await expect(done).rejects.toThrow(RECOVERY_TOO_LARGE_MESSAGE);
    expect(toolLines()).toEqual([
      expect.stringMatching(
        /^\[tool\] name=tar lane=none outcome=ok run_ms=\d+ exit_ms=\d+$/
      ),
    ]);
  });
});
