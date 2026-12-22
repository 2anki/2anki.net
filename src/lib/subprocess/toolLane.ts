import { AsyncLocalStorage } from 'node:async_hooks';

// The pool lane a conversion child task belongs to, so a [tool] line can be
// grouped by lane the same way the [conversion-pool] task lines are. A tool
// started outside a pool task (the main process) reads as 'none'.
export type ToolLane = 'upload' | 'background';

const laneStorage = new AsyncLocalStorage<ToolLane>();

export function runInToolLane<T>(lane: ToolLane, run: () => T): T {
  return laneStorage.run(lane, run);
}

export function currentToolLane(): ToolLane | 'none' {
  return laneStorage.getStore() ?? 'none';
}
