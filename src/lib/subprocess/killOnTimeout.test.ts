import { vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { killOnTimeout, killTreeOnTimeout } from './killOnTimeout';

interface Closed {
  code: number | null;
  signal: NodeJS.Signals | null;
}

function closed(child: ChildProcess): Promise<Closed> {
  return new Promise((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal }));
  });
}

function isAlive(pid: number): boolean {
  const ps = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], {
    encoding: 'utf8',
  });
  return ps.status === 0 && !ps.stdout.trim().startsWith('Z');
}

// Each launcher prints the pid of the sleep it starts, then behaves as named.
const LAUNCHER_THAT_WAITS = '/bin/sleep 20 & echo $!; wait';
const LAUNCHER_THAT_EXITS = '/bin/sleep 20 & echo $!; exit 0';

interface ExitedTool {
  child: ChildProcess;
  kill: ReturnType<typeof vi.fn>;
  stdout: PassThrough;
}

function toolThatHasExited(pid: number): ExitedTool {
  const kill = vi.fn(() => true);
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    pid,
    exitCode: 0,
    signalCode: null,
    kill,
    stdout,
    stderr: new PassThrough(),
  }) as unknown as ChildProcess;
  return { child, kill, stdout };
}

describe('tool timeouts', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  const started: number[] = [];

  function firstLine(child: ChildProcess): Promise<number> {
    return new Promise((resolve) => {
      child.stdout?.once('data', (chunk: Buffer) => {
        const pid = Number(chunk.toString().trim());
        started.push(pid);
        resolve(pid);
      });
    });
  }

  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    vi.useRealTimers();
    for (const pid of started.splice(0)) {
      if (isAlive(pid)) process.kill(pid, 'SIGKILL');
    }
  });

  it('kills a tool that runs past the limit and names it in the log', async () => {
    const child = spawn('/bin/sleep', ['20']);
    killOnTimeout(child, 'sleep', 1000);

    await expect(closed(child)).resolves.toEqual({
      code: null,
      signal: 'SIGKILL',
    });
    expect(warn).toHaveBeenCalledWith(
      `[subprocess] sleep pid=${child.pid} timed out after 1s, killing it`
    );
  });

  it('leaves a tool that finishes in time alone', async () => {
    const child = spawn('/bin/sleep', ['0']);
    killOnTimeout(child, 'sleep', 30_000);

    await expect(closed(child)).resolves.toEqual({ code: 0, signal: null });
    expect(warn).not.toHaveBeenCalled();
  });

  it('sends no signal to a tool that has already exited, since its pid may belong to another process now', () => {
    vi.useFakeTimers();
    const tool = toolThatHasExited(4242);
    killTreeOnTimeout(tool.child, 'soffice', 1000);

    vi.advanceTimersByTime(1000);

    expect(tool.kill).not.toHaveBeenCalled();
    expect(tool.stdout.destroyed).toBe(true);
  });

  it('says in the log that a tool which had already exited only had its pipes closed', () => {
    vi.useFakeTimers();
    const tool = toolThatHasExited(4242);
    killOnTimeout(tool.child, 'pdftoppm', 1000);

    vi.advanceTimersByTime(1000);

    expect(warn.mock.calls).toEqual([
      [
        '[subprocess] pdftoppm pid=4242 timed out after 1s; it had already exited, so only its output pipes were closed',
      ],
    ]);
  });

  it('kills the process a launcher started, not only the launcher, and logs what pkill returned', async () => {
    const launcher = spawn('/bin/sh', ['-c', LAUNCHER_THAT_WAITS]);
    const sleepPid = await firstLine(launcher);
    killTreeOnTimeout(launcher, 'launcher', 300);

    await closed(launcher);

    await vi.waitFor(() => expect(isAlive(sleepPid)).toBe(false), {
      timeout: 3000,
    });
    expect(warn).toHaveBeenCalledWith(
      `[subprocess] launcher pid=${launcher.pid} pkill of its children exited 0`
    );
  });

  // The sleep outlives the launcher and holds its output pipe, so without the
  // pipes being closed the close event would wait the full 20 seconds.
  it('lets close arrive when the tool has exited but a process it started holds the pipes', async () => {
    const launcher = spawn('/bin/sh', ['-c', LAUNCHER_THAT_EXITS]);
    await firstLine(launcher);
    killTreeOnTimeout(launcher, 'launcher', 300);

    await expect(closed(launcher)).resolves.toEqual({ code: 0, signal: null });
  });
});
