import { vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { logToolDuration, type ToolName } from './logToolDuration';
import { killOnTimeout, markTimedOut } from './killOnTimeout';
import { runInToolLane } from './toolLane';

const LINE =
  /^\[tool\] name=[a-z_]+ lane=(none|upload|background) outcome=(ok|failed|timeout|error) run_ms=\d+ exit_ms=\d+$/;
const SENTINEL = 'SENTINEL_9f3a';
const NODE = process.execPath;
const HANG = 'setTimeout(()=>{},60000)';

function closed(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => child.once('close', () => resolve()));
}

describe('logToolDuration', () => {
  let info: ReturnType<typeof vi.spyOn>;
  let log: ReturnType<typeof vi.spyOn>;
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    info = vi.spyOn(console, 'info').mockImplementation(() => {});
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    error = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function lines(): string[] {
    return info.mock.calls.map((c: unknown[]) => String(c[0]));
  }

  it('logs outcome=ok for exit code 0', async () => {
    const child = spawn(NODE, ['-e', '0'], { stdio: 'ignore' });
    logToolDuration(child, 'pdfinfo');
    await closed(child);
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatch(
      /^\[tool\] name=pdfinfo lane=none outcome=ok run_ms=\d+ exit_ms=\d+$/
    );
  });

  it('logs outcome=failed for a non-zero exit', async () => {
    const child = spawn(NODE, ['-e', 'process.exit(3)'], { stdio: 'ignore' });
    logToolDuration(child, 'tar');
    await closed(child);
    expect(lines()).toEqual([
      expect.stringMatching(
        /^\[tool\] name=tar lane=none outcome=failed run_ms=\d+ exit_ms=\d+$/
      ),
    ]);
  });

  it('logs outcome=failed when a signal ends the tool', async () => {
    const child = spawn(NODE, ['-e', HANG], { stdio: 'ignore' });
    logToolDuration(child, 'soffice');
    child.kill('SIGKILL');
    await closed(child);
    expect(lines()).toEqual([
      expect.stringMatching(
        /^\[tool\] name=soffice lane=none outcome=failed run_ms=\d+ exit_ms=\d+$/
      ),
    ]);
  });

  it('logs outcome=timeout when the existing timeout kills the tool', async () => {
    const child = spawn(NODE, ['-e', HANG], { stdio: 'ignore' });
    logToolDuration(child, 'pdftoppm');
    killOnTimeout(child, 'pdftoppm', 40);
    await closed(child);
    expect(lines()).toEqual([
      expect.stringMatching(
        /^\[tool\] name=pdftoppm lane=none outcome=timeout run_ms=\d+ exit_ms=\d+$/
      ),
    ]);
    // the existing warning is still written, unchanged
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\[subprocess\] pdftoppm pid=\d+ timed out after 0s, killing it$/
      )
    );
  });

  it('does not report a timeout for a tool that had already exited', async () => {
    const kill = vi.fn(() => true);
    const fake = Object.assign(new EventEmitter(), {
      pid: 4242,
      exitCode: 0,
      signalCode: null,
      kill,
      stdout: null,
      stderr: null,
    }) as unknown as ChildProcess;
    logToolDuration(fake, 'pdfinfo');
    killOnTimeout(fake, 'pdfinfo', 20);
    await new Promise((r) => setTimeout(r, 60));
    fake.emit('close', 0, null);
    expect(kill).not.toHaveBeenCalled();
    expect(lines()).toEqual([
      expect.stringMatching(
        /^\[tool\] name=pdfinfo lane=none outcome=ok run_ms=\d+ exit_ms=\d+$/
      ),
    ]);
  });

  it('logs outcome=error for a spawn failure and the caller sees the same error', async () => {
    const missing = path.join(os.tmpdir(), 'no-such-tool-binary-xyz');
    const control = spawn(missing, []);
    const controlError = await new Promise<NodeJS.ErrnoException>((resolve) => {
      control.once('error', resolve);
    });

    const child = spawn(missing, []);
    logToolDuration(child, 'python_deck');
    const seen: Error[] = [];
    child.on('error', (e) => seen.push(e));
    await closed(child);
    expect(seen).toHaveLength(1);
    expect(seen[0].message).toBe(controlError.message);
    expect((seen[0] as NodeJS.ErrnoException).code).toBe('ENOENT');
    expect(lines()).toEqual([
      expect.stringMatching(
        /^\[tool\] name=python_deck lane=none outcome=error run_ms=\d+ exit_ms=\d+$/
      ),
    ]);
  });

  it('adds no error listener, so an unhandled spawn error still surfaces', async () => {
    const child = spawn(path.join(os.tmpdir(), 'no-such-tool-binary-xyz'), []);
    logToolDuration(child, 'tar');
    expect(child.listenerCount('error')).toBe(0);
    child.once('error', () => {});
    await closed(child);
  });

  it('logs exactly one line when both exit and close fire', () => {
    const fake = Object.assign(
      new EventEmitter(),
      {}
    ) as unknown as ChildProcess;
    logToolDuration(fake, 'pdfimages');
    fake.emit('exit', 0, null);
    fake.emit('close', 0, null);
    fake.emit('exit', 0, null);
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatch(
      /^\[tool\] name=pdfimages lane=none outcome=ok run_ms=\d+ exit_ms=\d+$/
    );
  });

  it('measures run_ms with a monotonic clock', () => {
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValueOnce(1000);
    const fake = new EventEmitter() as unknown as ChildProcess;
    logToolDuration(fake, 'pdfinfo');
    now.mockReturnValueOnce(1250.7);
    fake.emit('close', 0, null);
    expect(lines()).toEqual([
      '[tool] name=pdfinfo lane=none outcome=ok run_ms=250 exit_ms=250',
    ]);
  });

  function parsed(line: string) {
    const m = /run_ms=(\d+) exit_ms=(\d+)$/.exec(line);
    return { run: Number(m?.[1]), exit: Number(m?.[2]) };
  }

  it('measures run_ms to close and exit_ms to exit, from separate events', () => {
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValueOnce(1000);
    const fake = new EventEmitter() as unknown as ChildProcess;
    logToolDuration(fake, 'soffice');
    now.mockReturnValueOnce(1100.9);
    fake.emit('exit', 0, null);
    now.mockReturnValueOnce(1900.2);
    fake.emit('close', 0, null);
    expect(lines()).toEqual([
      '[tool] name=soffice lane=none outcome=ok run_ms=900 exit_ms=100',
    ]);
  });

  it('logs nothing at exit alone, only at close', () => {
    const fake = new EventEmitter() as unknown as ChildProcess;
    logToolDuration(fake, 'tar');
    fake.emit('exit', 0, null);
    expect(lines()).toEqual([]);
  });

  it('shows the pipe-hold time when a grandchild keeps the output open after the tool exited', async () => {
    // The tool starts a grandchild that inherits its output pipes and waits
    // for end-of-input on fd 3, which only this test can send. So 'exit' is
    // observed first and 'close' cannot happen until the test releases it: no
    // wall-clock threshold, and the clock is driven by hand.
    const grandchild =
      "process.stdin.resume();process.stdin.on('end',()=>process.exit(0))";
    const script = `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(
      grandchild
    )}],{stdio:[3,'inherit','inherit']}).unref();process.exit(0)`;
    let clock = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const child = spawn(NODE, ['-e', script], {
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', () => {});
    child.stderr?.on('data', () => {});
    logToolDuration(child, 'soffice');

    try {
      clock = 1100;
      await new Promise<void>((resolve) => child.once('exit', () => resolve()));
      // Our listener ran after the helper's, so the helper has stamped the exit.
      expect(lines()).toEqual([]);

      clock = 1900;
      const closedP = closed(child);
      (child.stdio[3] as NodeJS.WritableStream).end();
      await closedP;

      expect(lines()).toEqual([
        '[tool] name=soffice lane=none outcome=ok run_ms=900 exit_ms=100',
      ]);
    } finally {
      // Release the grandchild even if an assertion above failed, so it never
      // outlives the test. Ending an already ended stream is harmless.
      (child.stdio[3] as NodeJS.WritableStream | null)?.end();
    }
  });

  it('keeps exit_ms at or below run_ms for a normal run', async () => {
    const child = spawn(NODE, ['-e', '0'], { stdio: 'ignore' });
    logToolDuration(child, 'pdfinfo');
    await closed(child);
    const { run, exit } = parsed(lines()[0]);
    expect(exit).toBeLessThanOrEqual(run);
  });

  it('sets exit_ms equal to run_ms for a tool that never started', async () => {
    const child = spawn(path.join(os.tmpdir(), 'no-such-tool-binary-xyz'), []);
    logToolDuration(child, 'python_deck');
    child.once('error', () => {});
    await closed(child);
    const { run, exit } = parsed(lines()[0]);
    expect(exit).toBe(run);
    expect(lines()[0]).toMatch(/outcome=error/);
  });

  it('marks a hand-wired timeout flag as timeout even when the exit code is 0', () => {
    const fake = new EventEmitter() as unknown as ChildProcess;
    markTimedOut(fake);
    logToolDuration(fake, 'python_pin');
    fake.emit('close', 0, null);
    expect(lines()[0]).toMatch(/outcome=timeout/);
  });

  it('leaks nothing from argv, env, cwd, output or the error message', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${SENTINEL}-`));
    try {
      const script = `process.stdout.write('${SENTINEL}');process.stderr.write('${SENTINEL}');process.exit(2)`;
      const child = spawn(NODE, ['-e', script, SENTINEL], {
        cwd: dir,
        env: { ...process.env, LEAK: SENTINEL },
      });
      child.stdout.on('data', () => {});
      child.stderr.on('data', () => {});
      logToolDuration(child, 'python_occlusion');
      await closed(child);

      const missing = spawn(path.join(dir, SENTINEL), [SENTINEL], { cwd: dir });
      logToolDuration(missing, 'python_photo');
      const missingError = new Promise<Error>((resolve) =>
        missing.once('error', resolve)
      );
      await closed(missing);
      expect((await missingError).message).toContain(SENTINEL);

      expect(lines()).toHaveLength(2);
      for (const l of lines()) expect(l).toMatch(LINE);
      for (const spy of [info, log, warn, error]) {
        expect(JSON.stringify(spy.mock.calls)).not.toContain(SENTINEL);
        expect(JSON.stringify(spy.mock.calls)).not.toMatch(/pid=/);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('logs an unknown category as unknown and never echoes it', async () => {
    for (const hostile of [
      `${SENTINEL} rm -rf`,
      'constructor',
      '__proto__',
      'pdfinfo\nfake',
    ]) {
      const fake = new EventEmitter() as unknown as ChildProcess;
      logToolDuration(fake, hostile as ToolName);
      fake.emit('close', 0, null);
    }
    expect(lines()).toHaveLength(4);
    for (const l of lines()) {
      expect(l).toMatch(
        /^\[tool\] name=unknown lane=none outcome=ok run_ms=\d+ exit_ms=\d+$/
      );
    }
  });

  it.each(['upload', 'background'] as const)(
    'names the %s lane for a tool started inside that pool task',
    (lane) => {
      const fake = new EventEmitter() as unknown as ChildProcess;
      runInToolLane(lane, () => logToolDuration(fake, 'pdftoppm'));
      fake.emit('close', 0, null);
      expect(lines()).toEqual([
        expect.stringMatching(
          new RegExp(
            `^\\[tool\\] name=pdftoppm lane=${lane} outcome=ok run_ms=\\d+ exit_ms=\\d+$`
          )
        ),
      ]);
    }
  );

  it('keeps the lane of the task that started the tool when it closes after the task', async () => {
    const fake = new EventEmitter() as unknown as ChildProcess;
    await runInToolLane('upload', async () => {
      await Promise.resolve();
      logToolDuration(fake, 'soffice');
    });
    runInToolLane('background', () => fake.emit('close', 0, null));
    expect(lines()[0]).toMatch(/ lane=upload /);
  });

  it('never throws into the caller when the child cannot be observed', () => {
    const broken = {
      once() {
        throw new Error(SENTINEL);
      },
      on() {
        throw new Error(SENTINEL);
      },
    } as unknown as ChildProcess;
    expect(() => logToolDuration(broken, 'tar')).not.toThrow();
    expect(info).not.toHaveBeenCalled();
  });

  it('never throws out of the event handler when logging fails', () => {
    const fake = new EventEmitter() as unknown as ChildProcess;
    logToolDuration(fake, 'tar');
    info.mockImplementation(() => {
      throw new Error(SENTINEL);
    });
    expect(() => fake.emit('close', 0, null)).not.toThrow();
  });
});
