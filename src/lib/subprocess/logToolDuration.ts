import { performance } from 'node:perf_hooks';
import type { ChildProcess } from 'node:child_process';
import { hasTimedOut } from './killOnTimeout';
import { currentToolLane } from './toolLane';

// The closed set of tool categories. A line carries one of these and nothing
// else that names the tool, so a log reader can group durations by tool
// without any file, argument, id or output reaching the line.
export const TOOL_NAMES = [
  'pdftoppm',
  'pdfinfo',
  'pdfimages',
  'soffice',
  'python_deck',
  'python_occlusion',
  'python_photo',
  'python_pin',
  'python_merge',
  'tar',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

type Outcome = 'ok' | 'failed' | 'timeout' | 'error';

function categoryOf(name: string): ToolName | 'unknown' {
  return (TOOL_NAMES as readonly string[]).includes(name)
    ? (name as ToolName)
    : 'unknown';
}

// Node reports a tool that could not start (missing binary, EACCES) as an
// 'error' event followed by 'close' with a negative code, and no 'exit'. Reading
// that code means no 'error' listener is added here, so a call site that has
// none keeps Node's throw on an unhandled 'error', and one that has one is
// not affected.
function outcomeOf(
  child: ChildProcess,
  code: number | null,
  signal: NodeJS.Signals | null
): Outcome {
  if (hasTimedOut(child)) return 'timeout';
  if (code !== null && code < 0) return 'error';
  if (code === 0 && signal === null) return 'ok';
  return 'failed';
}

// Logs one `[tool] name=<category> lane=<upload|background|none> outcome=<...>
// run_ms=<n> exit_ms=<n>` line when the tool is done, with the pool lane of the
// task that started it, so deadlines can later be set from measured
// durations. run_ms runs to 'close', the point the caller waits for, so a tool
// whose output pipes are held open after it exited still shows its full wait.
// exit_ms runs to 'exit'; the gap between the two is the pipe-hold time. A tool
// that failed to start has no 'exit', and then exit_ms equals run_ms. It only
// listens: no timer, no kill, no stdio, no 'error' listener. A tool whose pipes
// never close never logs; for example a tar killed on its deadline whose
// output pipe a grandchild still holds, because tar's cleanup does not close
// the pipes. Both times are when this process handled the event, not when the
// kernel ended the tool. Nothing from the child or its events is read except
// the exit code and signal, and any failure here is swallowed.
export function logToolDuration(child: ChildProcess, name: ToolName): void {
  try {
    const category = categoryOf(name);
    const lane = currentToolLane();
    const startedAt = performance.now();
    let logged = false;
    let exitedAt: number | null = null;
    const elapsed = (at: number) => Math.max(0, Math.floor(at - startedAt));
    const onExit = () => {
      try {
        if (exitedAt === null) exitedAt = performance.now();
      } catch {
        // Measuring must never affect the caller.
      }
    };
    const onClose = (code: number | null, signal: NodeJS.Signals | null) => {
      try {
        if (logged) return;
        logged = true;
        const closedAt = performance.now();
        const outcome = outcomeOf(child, code, signal);
        const runMs = elapsed(closedAt);
        const exitMs =
          exitedAt === null ? runMs : Math.min(elapsed(exitedAt), runMs);
        console.info(
          `[tool] name=${category} lane=${lane} outcome=${outcome} run_ms=${runMs} exit_ms=${exitMs}`
        );
      } catch {
        // Measuring must never affect the caller.
      }
    };
    child.once('exit', onExit);
    child.once('close', onClose);
  } catch {
    // Measuring must never affect the caller.
  }
}
