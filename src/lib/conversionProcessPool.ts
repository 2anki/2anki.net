import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  ChildMemorySample,
  ChildToParentMessage,
  ParentToChildMessage,
  rebuildTaskError,
} from './conversionChildProtocol';
import type {
  NotionHold,
  NotionTokenCooldowns,
} from '../services/NotionService/helpers/notionTokenCooldown';
import { CONVERSION_CHILD_MAX_OLD_SPACE_ARG } from './conversionMemoryLimits';
import {
  ConversionChildCrashedError,
  ConversionQueueRefusedError,
  ConversionTimedOutError,
  createWorkerTerminationError,
} from './workerTermination';

// The subset of ChildProcess the pool uses. A test fork can satisfy it with an
// EventEmitter plus these three methods — no real process required.
export interface PooledChild {
  readonly pid?: number;
  readonly connected: boolean;
  send(message: ParentToChildMessage): boolean;
  kill(signal?: NodeJS.Signals | number): boolean;
  disconnect(): void;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  on(
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void
  ): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface ChildForkOptions {
  execArgv: string[];
  env: NodeJS.ProcessEnv;
  detached: boolean;
  serialization: 'advanced';
  stdio: Array<'inherit' | 'ipc'>;
}

export type ForkFn = (
  modulePath: string,
  args: string[],
  options: ChildForkOptions
) => PooledChild;

interface TimerApi {
  setTimeoutFn: (cb: () => void, ms: number) => unknown;
  clearTimeoutFn: (handle: unknown) => void;
  setIntervalFn: (cb: () => void, ms: number) => unknown;
  clearIntervalFn: (handle: unknown) => void;
}

export interface ProcessPoolDeps extends Partial<TimerApi> {
  forkFn: ForkFn;
  childModulePath: string;
  childExecArgv: string[];
  childEnv: NodeJS.ProcessEnv;
  maxChildren: number;
  recycleTasks: number;
  retireRssBytes: number;
  guardRssBytes: number;
  killGraceMs?: number;
  rssPollMs?: number;
  uploadRunLimitMs?: number;
  readChildRss?: (pid: number) => number | null;
  chatDocxRssHeadroomBytes?: number;
  chatDocxRssPollMs?: number;
  killGroupFn?: (pid: number, signal: NodeJS.Signals) => void;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  now?: () => number;
  notionCooldowns?: NotionTokenCooldowns;
}

// Background work (a Notion conversion nobody is waiting on in the browser) may
// hold every child but one, so a sync upload never queues behind it. Within that
// lane, an owner already running a task yields to an owner who is not, and no
// owner runs more than BACKGROUND_TASKS_PER_OWNER at once, so one account's
// batch of large pages cannot fill the lane (2026-10-11: eleven long
// Notion jobs from one account held all four children for 80 minutes while
// every upload on the site hung).
// One owner runs at most this many background tasks at once, however many
// children are free: its conversions share one Notion token and its rate limit,
// and the remaining background children stay open for other owners.
export const BACKGROUND_TASKS_PER_OWNER = 3;

// The longest an upload may hold a child, counted from dispatch so queue time
// does not eat into it. It has to end before Apache does: a browser waiting on
// /api/upload gets a 502 after 900 s (UPLOAD_PROXY_TIMEOUT_SECONDS in
// scripts/deploy-blue-green.sh), and a stop at 14 minutes leaves a minute to
// answer with the time-budget message instead. Apache also counts the time in
// the queue, a Drive or Dropbox download, and each deck of a claim that builds
// several, so those can still end in the 502. The longest healthy upload
// measured on prod ran 564 s (week of 2026-12-02). Background work has no
// limit: healthy Notion conversions run far longer and their maximum is still
// rising.
export const UPLOAD_RUN_LIMIT_MS = 14 * 60 * 1000;

export interface BackgroundLane {
  kind: 'background';
  owner: string;
}

// A chat Word conversion is a short task a person is waiting on, but its
// bytes are untrusted. It runs in a child of its own, one at a time across the
// whole pool and outside maxChildren, so uploads and background work keep every
// child they had before chat Word files existed, and neither can take it. That
// child is forked per task and retired after it. The parent reads its RSS every
// CHAT_DOCX_RSS_POLL_MS and kills it past the headroom, because the child's own
// event loop is blocked while mammoth inflates. Before chat Word work moved
// here it ran in the server process under the 16G heap, so one bounded child
// is less than that path could already take.
export const CHAT_DOCX_RSS_HEADROOM_BYTES = 512 * 1024 * 1024;
const CHAT_DOCX_RSS_POLL_MS = 200;

// The one chat Word child is shared by every account, so the next task goes to
// the owner served longest ago, and one owner may have at most
// CHAT_DOCX_TASKS_PER_OWNER tasks in flight (one running, one waiting). A
// queued task waits longer than the 30 s run limit before it is refused, so a
// fair turn behind other owners' tasks still runs.
export const CHAT_DOCX_TASKS_PER_OWNER = 2;
export const CHAT_DOCX_QUEUE_WAIT_LIMIT_MS = 60_000;

export interface ChatDocxLane {
  kind: 'chat-docx';
  owner: string;
}

export type TaskLane = BackgroundLane | ChatDocxLane;

function isBackground(lane: TaskLane): lane is BackgroundLane {
  return lane.kind === 'background';
}

function isChatDocxLane(lane: TaskLane | undefined): lane is ChatDocxLane {
  return lane?.kind === 'chat-docx';
}

function isChatDocxTask(task: QueuedTask): boolean {
  return isChatDocxLane(task.lane);
}

function laneName(lane: TaskLane | undefined): string {
  return lane == null ? 'upload' : lane.kind;
}

interface QueuedTask {
  taskId: number;
  payload: unknown;
  lane?: TaskLane;
  runLimitMs?: number;
  spare?: { queueWaitTimer: unknown };
  enqueuedAt: number;
  startedAt: number | null;
  onProgress?: (step: string) => void;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  settled: boolean;
}

type ChildSlot = 'shared' | 'chat-docx';

interface ChildRecord {
  child: PooledChild;
  slot: ChildSlot;
  pid?: number;
  status: 'starting' | 'idle' | 'busy' | 'retiring';
  current: QueuedTask | null;
  tasksCompleted: number;
  lastMemory: ChildMemorySample | null;
  lastProcRssBytes: number | null;
  killTimer: unknown;
  taskTimeouts: unknown[];
  taskIntervals: unknown[];
}

export interface RunningTask {
  taskId: number;
  pid: number | null;
  runMs: number;
}

const DEFAULT_KILL_GRACE_MS = 10_000;
const DEFAULT_RSS_POLL_MS = 5_000;
const MEMORY_LOG_INTERVAL_MS = 60_000;
const BYTES_PER_MB = 1024 * 1024;

export function readProcRss(pid: number): number | null {
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const match = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
    return match ? Number(match[1]) * 1024 : null;
  } catch {
    return null;
  }
}

const PS_RSS_TIMEOUT_MS = 1_000;

export function readPsRss(pid: number): number | null {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    const output = execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], {
      encoding: 'utf8',
      timeout: PS_RSS_TIMEOUT_MS,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return /^\d+$/.test(output) ? Number(output) * 1024 : null;
  } catch {
    return null;
  }
}

export function defaultRssReader(
  platform: NodeJS.Platform = process.platform
): (pid: number) => number | null {
  return platform === 'linux' ? readProcRss : readPsRss;
}

function defaultKillGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // The group is already gone, or the child never became a group leader.
  }
}

export class ConversionProcessPool {
  private readonly queue: QueuedTask[] = [];

  private readonly children: ChildRecord[] = [];

  private nextTaskId = 1;

  private draining = false;

  private drainResolve: (() => void) | null = null;

  private drainTimer: unknown = null;

  private maintenanceTimer: unknown = null;

  private ticksSinceMemoryLog = 0;

  private stopRelayingNotionHolds: (() => void) | null = null;

  private readonly timers: TimerApi;

  private readonly killGraceMs: number;

  private readonly rssPollMs: number;

  private readonly uploadRunLimitMs: number;

  private readonly readChildRss: (pid: number) => number | null;

  private readonly chatDocxRssHeadroomBytes: number;

  private readonly chatDocxRssPollMs: number;

  private readonly chatDocxServedAt = new Map<string, number>();

  private chatDocxServeCount = 0;

  private readonly killGroup: (pid: number, signal: NodeJS.Signals) => void;

  private readonly log: (line: string) => void;

  private readonly warn: (line: string) => void;

  private readonly now: () => number;

  constructor(private readonly deps: ProcessPoolDeps) {
    this.timers = {
      setTimeoutFn:
        deps.setTimeoutFn ??
        ((cb, ms) => {
          const t = setTimeout(cb, ms);
          (t as { unref?: () => void }).unref?.();
          return t;
        }),
      clearTimeoutFn:
        deps.clearTimeoutFn ?? ((h) => clearTimeout(h as NodeJS.Timeout)),
      setIntervalFn:
        deps.setIntervalFn ??
        ((cb, ms) => {
          const t = setInterval(cb, ms);
          (t as { unref?: () => void }).unref?.();
          return t;
        }),
      clearIntervalFn:
        deps.clearIntervalFn ?? ((h) => clearInterval(h as NodeJS.Timeout)),
    };
    this.killGraceMs = deps.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    this.rssPollMs = deps.rssPollMs ?? DEFAULT_RSS_POLL_MS;
    this.uploadRunLimitMs = deps.uploadRunLimitMs ?? UPLOAD_RUN_LIMIT_MS;
    this.readChildRss = deps.readChildRss ?? defaultRssReader();
    this.chatDocxRssHeadroomBytes =
      deps.chatDocxRssHeadroomBytes ?? CHAT_DOCX_RSS_HEADROOM_BYTES;
    this.chatDocxRssPollMs = deps.chatDocxRssPollMs ?? CHAT_DOCX_RSS_POLL_MS;
    this.killGroup = deps.killGroupFn ?? defaultKillGroup;
    this.log = deps.log ?? ((line) => console.info(line));
    this.warn = deps.warn ?? ((line) => console.warn(line));
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    if (this.maintenanceTimer == null) {
      this.maintenanceTimer = this.timers.setIntervalFn(
        () => this.maintenanceTick(),
        this.rssPollMs
      );
    }
    if (this.stopRelayingNotionHolds == null && this.deps.notionCooldowns) {
      this.stopRelayingNotionHolds = this.deps.notionCooldowns.onHold((hold) =>
        this.sendNotionHold(hold, null)
      );
    }
    this.maybeDispatch();
  }

  private sendNotionHold(hold: NotionHold, from: ChildRecord | null): void {
    for (const record of this.children) {
      if (record === from) continue;
      this.sendNotionHoldTo(record, hold);
    }
  }

  private sendNotionHoldTo(record: ChildRecord, hold: NotionHold): void {
    if (record.status === 'retiring' || !record.child.connected) return;
    try {
      record.child.send({
        kind: 'notion-hold',
        key: hold.key,
        deadline: hold.deadline,
      });
    } catch (error) {
      this.warn(
        `[conversion-pool] notion-hold relay failed pid=${record.pid ?? 'unknown'}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  private relayNotionHold(record: ChildRecord, message: unknown): void {
    const hold = this.deps.notionCooldowns?.applyRelayedHold(message);
    if (hold == null) return;
    this.sendNotionHold(hold, record);
  }

  runTask(
    payload: unknown,
    onProgress?: (step: string) => void,
    lane?: TaskLane,
    runLimitMs?: number
  ): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      if (isChatDocxLane(lane) && this.chatDocxOwnerIsFull(lane.owner)) {
        this.warn(
          `[conversion-pool] queue-full lane=chat-docx per_owner=${CHAT_DOCX_TASKS_PER_OWNER}, refused before it ran`
        );
        reject(new ConversionQueueRefusedError('owner_queue_full', 0));
        return;
      }
      this.queue.push({
        taskId: this.nextTaskId++,
        payload,
        lane,
        runLimitMs,
        enqueuedAt: this.now(),
        startedAt: null,
        onProgress,
        resolve,
        reject,
        settled: false,
      });
      this.maybeDispatch();
    });
  }

  // Work nobody is waiting on, such as the upload census, may use the chat
  // Word child only when no chat Word task runs or waits. A chat Word task that
  // queues after it goes first, and it is refused once it has waited
  // queueWaitLimitMs, so it never holds up a chat attachment it found queued
  // and is never left waiting the chat queue limit.
  runSpareChatDocxTask(
    payload: unknown,
    owner: string,
    runLimitMs: number,
    queueWaitLimitMs: number
  ): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      if (this.chatDocxLaneInUse()) {
        reject(new ConversionQueueRefusedError('lane_busy', 0));
        return;
      }
      const task: QueuedTask = {
        taskId: this.nextTaskId++,
        payload,
        lane: { kind: 'chat-docx', owner },
        runLimitMs,
        enqueuedAt: this.now(),
        startedAt: null,
        resolve,
        reject,
        settled: false,
      };
      task.spare = {
        queueWaitTimer: this.timers.setTimeoutFn(
          () => this.refuseQueuedSpareTask(task, queueWaitLimitMs),
          queueWaitLimitMs
        ),
      };
      this.queue.push(task);
      this.maybeDispatch();
    });
  }

  private chatDocxLaneInUse(): boolean {
    return (
      this.queue.some(isChatDocxTask) || this.busyLanes().some(isChatDocxLane)
    );
  }

  private refuseQueuedSpareTask(task: QueuedTask, limitMs: number): void {
    const index = this.queue.indexOf(task);
    if (index < 0) return;
    this.queue.splice(index, 1);
    this.warn(
      `[conversion-pool] queue-wait lane=chat-docx spare limit_ms=${limitMs}, refused before it ran`
    );
    this.settle(
      task,
      'reject',
      new ConversionQueueRefusedError(
        'queue_wait',
        this.now() - task.enqueuedAt
      )
    );
    this.maybeDispatch();
  }

  describe(): {
    queueSize: number;
    threads: number;
    utilization: number;
    children: number;
    childrenRssMb: number;
    busyBackground: number;
    busyChatDocx: number;
    queuedInteractive: number;
    oldestInteractiveWaitMs: number;
    uploadRuns: RunningTask[];
    backgroundRuns: RunningTask[];
  } {
    const live = this.children.length;
    const busy = this.children.filter((c) => c.status === 'busy').length;
    const childrenRssBytes = this.children.reduce(
      (sum, c) => sum + (c.lastMemory?.rss ?? c.lastProcRssBytes ?? 0),
      0
    );
    return {
      queueSize: this.queue.length,
      threads: live,
      utilization: live === 0 ? 0 : Number((busy / live).toFixed(2)),
      children: live,
      childrenRssMb: Math.round(childrenRssBytes / BYTES_PER_MB),
      busyBackground: this.busyLanes().filter(isBackground).length,
      busyChatDocx: this.busyLanes().filter(isChatDocxLane).length,
      queuedInteractive: this.queue.filter((t) => t.lane == null).length,
      oldestInteractiveWaitMs: this.oldestInteractiveWaitMs(),
      uploadRuns: this.runningTasks((task) => task.lane == null),
      backgroundRuns: this.runningTasks(
        (task) => task.lane != null && isBackground(task.lane)
      ),
    };
  }

  // How long each task still running in a lane has held its child, and which
  // child. A child whose subprocess hangs stays busy without queueing
  // anything, so the queue-wait figure above never shows it.
  private runningTasks(inLane: (task: QueuedTask) => boolean): RunningTask[] {
    const at = this.now();
    return this.children.flatMap((record) => {
      const task = record.current;
      if (record.status !== 'busy' || task?.startedAt == null) return [];
      if (!inLane(task)) return [];
      return [
        {
          taskId: task.taskId,
          pid: record.pid ?? null,
          runMs: at - task.startedAt,
        },
      ];
    });
  }

  private oldestInteractiveWaitMs(): number {
    const oldest = this.queue.find((task) => task.lane == null);
    return oldest == null ? 0 : Math.max(0, this.now() - oldest.enqueuedAt);
  }

  async shutdown(timeoutMs?: number): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    if (this.maintenanceTimer != null) {
      this.timers.clearIntervalFn(this.maintenanceTimer);
      this.maintenanceTimer = null;
    }
    const done = new Promise<void>((resolve) => {
      this.drainResolve = resolve;
    });
    if (timeoutMs != null) {
      this.drainTimer = this.timers.setTimeoutFn(
        () => this.onDrainTimeout(),
        timeoutMs
      );
    }
    this.pumpDrain();
    await done;
  }

  private maybeDispatch(): void {
    for (const record of this.children) {
      if (this.queue.length === 0) break;
      if (record.status !== 'idle') continue;
      const next = this.takeNextTask(record);
      if (next == null) continue;
      this.dispatchTo(record, next);
    }
    this.retireIdleChatDocxChild();
    // Spawn only enough new children to cover the still-queued tasks, counting
    // children that are already starting as pending capacity so a single task
    // does not spin up the whole pool. Retiring children still count toward the
    // cap, so a replacement waits for the retiring one to exit.
    const shared = this.children.filter((c) => c.slot === 'shared');
    const startingCount = shared.filter((c) => c.status === 'starting').length;
    let sharedCount = shared.length;
    let needed =
      this.queue.filter((task) => !isChatDocxTask(task)).length - startingCount;
    while (needed > 0 && sharedCount < this.deps.maxChildren) {
      this.spawnChild('shared');
      sharedCount += 1;
      needed -= 1;
    }
    if (
      this.queue.some(isChatDocxTask) &&
      !this.children.some((c) => c.slot === 'chat-docx')
    ) {
      this.spawnChild('chat-docx');
    }
    // Keep one child warm so the first request after an idle spell is fast.
    if (!this.draining && sharedCount === 0) {
      this.spawnChild('shared');
    }
  }

  private retireIdleChatDocxChild(): void {
    if (this.queue.some(isChatDocxTask)) return;
    for (const record of this.children) {
      if (record.slot === 'chat-docx' && record.status === 'idle') {
        this.retire(record);
      }
    }
  }

  private busyLanes(): TaskLane[] {
    return this.children.flatMap((c) =>
      c.status === 'busy' && c.current?.lane != null ? [c.current.lane] : []
    );
  }

  private takeTaskAt(index: number): QueuedTask | null {
    if (index < 0) return null;
    return this.queue.splice(index, 1)[0];
  }

  private takeNextTask(record: ChildRecord): QueuedTask | null {
    if (record.slot === 'chat-docx') return this.takeNextChatDocxTask();
    const sharedTask = (task: QueuedTask) => !isChatDocxTask(task);
    // A drain has a deadline; every child takes work so the queue clears fastest.
    if (this.draining) return this.takeTaskAt(this.queue.findIndex(sharedTask));
    const busyOwners = this.busyLanes()
      .filter(isBackground)
      .map((lane) => lane.owner);
    const backgroundCap = Math.max(1, this.deps.maxChildren - 1);
    const backgroundHasRoom = busyOwners.length < backgroundCap;
    const ownerHasRoom = (owner: string) =>
      busyOwners.filter((busy) => busy === owner).length <
      BACKGROUND_TASKS_PER_OWNER;
    const isRunnable = (task: QueuedTask) =>
      task.lane == null ||
      (isBackground(task.lane) &&
        backgroundHasRoom &&
        ownerHasRoom(task.lane.owner));
    let index = this.queue.findIndex(
      (task) =>
        isRunnable(task) &&
        (task.lane == null || !busyOwners.includes(task.lane.owner))
    );
    if (index < 0) index = this.queue.findIndex(isRunnable);
    return this.takeTaskAt(index);
  }

  private chatDocxOwnerIsFull(owner: string): boolean {
    const inFlight = [
      ...this.queue.map((task) => task.lane),
      ...this.busyLanes(),
    ].filter((lane) => isChatDocxLane(lane) && lane.owner === owner).length;
    return inFlight >= CHAT_DOCX_TASKS_PER_OWNER;
  }

  private takeNextChatDocxTask(): QueuedTask | null {
    let index = -1;
    let earliestServed = Infinity;
    const chatWaiting = this.queue.some(
      (task) => isChatDocxTask(task) && task.spare == null
    );
    this.queue.forEach((task, at) => {
      if (!isChatDocxLane(task.lane)) return;
      if (chatWaiting && task.spare != null) return;
      const served = this.chatDocxServedAt.get(task.lane.owner) ?? -1;
      if (served < earliestServed) {
        earliestServed = served;
        index = at;
      }
    });
    const task = this.takeTaskAt(index);
    if (isChatDocxLane(task?.lane)) this.markChatDocxServed(task.lane.owner);
    return task;
  }

  // An owner served before every owner still waiting sorts first whether it is
  // remembered or not, so it is forgotten and the map stays as small as the
  // queue.
  private markChatDocxServed(owner: string): void {
    this.chatDocxServedAt.set(owner, this.chatDocxServeCount++);
    const waitingOwners = new Set(
      this.queue.flatMap((task) =>
        isChatDocxLane(task.lane) ? [task.lane.owner] : []
      )
    );
    const earliestWaiting = Math.min(
      ...[...waitingOwners].map(
        (waiting) => this.chatDocxServedAt.get(waiting) ?? Infinity
      )
    );
    for (const [known, served] of this.chatDocxServedAt) {
      if (known === owner || waitingOwners.has(known)) continue;
      if (served < earliestWaiting) this.chatDocxServedAt.delete(known);
    }
  }

  private dispatchTo(record: ChildRecord, task: QueuedTask): void {
    record.status = 'busy';
    record.current = task;
    task.startedAt = this.now();
    if (task.spare != null)
      this.timers.clearTimeoutFn(task.spare.queueWaitTimer);
    if (isChatDocxTask(task) && !this.watchChatDocxRss(record, task)) return;
    if (task.runLimitMs != null) {
      const limitMs = task.runLimitMs;
      record.taskTimeouts.push(
        this.timers.setTimeoutFn(
          () => this.stopTask(record, task, limitMs),
          limitMs
        )
      );
    }
    record.child.send({
      kind: 'task',
      taskId: task.taskId,
      payload: task.payload,
    });
  }

  private readChatDocxRss(pid: number): number | null {
    const rss = this.readChildRss(pid);
    return rss != null && Number.isFinite(rss) ? rss : null;
  }

  // The headroom is the only bound on a chat Word child, so a child the parent
  // cannot measure does not run: no pid, no starting RSS, or a poll that reads
  // nothing all kill it.
  private watchChatDocxRss(record: ChildRecord, task: QueuedTask): boolean {
    const pid = record.pid;
    const startRss = pid == null ? null : this.readChatDocxRss(pid);
    if (pid == null || startRss == null) {
      this.killUnmeasuredChatDocxChild(record, task);
      return false;
    }
    record.lastProcRssBytes = startRss;
    record.taskIntervals.push(
      this.timers.setIntervalFn(() => {
        if (record.current !== task) return;
        const rss = this.readChatDocxRss(pid);
        if (rss == null) {
          this.killUnmeasuredChatDocxChild(record, task);
          return;
        }
        record.lastProcRssBytes = rss;
        if (rss - startRss <= this.chatDocxRssHeadroomBytes) return;
        this.warn(
          `[conversion-pool] rss-headroom pid=${pid} lane=chat-docx rss_mb=${Math.round(rss / BYTES_PER_MB)} start_rss_mb=${Math.round(startRss / BYTES_PER_MB)} headroom_mb=${Math.round(this.chatDocxRssHeadroomBytes / BYTES_PER_MB)}, killing it`
        );
        this.clearTaskTimers(record);
        record.status = 'retiring';
        this.forceKill(record);
      }, this.chatDocxRssPollMs)
    );
    return true;
  }

  private killUnmeasuredChatDocxChild(
    record: ChildRecord,
    task: QueuedTask
  ): void {
    this.warn(
      `[conversion-pool] rss-unreadable pid=${record.pid ?? 'unknown'} lane=chat-docx, killing it`
    );
    this.logTaskEnd(task, 'crashed');
    this.settle(
      task,
      'reject',
      new ConversionChildCrashedError({
        exitCode: null,
        signal: null,
        lastRssBytes: record.lastProcRssBytes,
        reason: 'conversion_rss_unreadable',
      })
    );
    this.clearTaskTimers(record);
    record.current = null;
    record.status = 'retiring';
    this.forceKill(record);
  }

  private clearTaskTimers(record: ChildRecord): void {
    for (const handle of record.taskTimeouts.splice(0)) {
      this.timers.clearTimeoutFn(handle);
    }
    for (const handle of record.taskIntervals.splice(0)) {
      this.timers.clearIntervalFn(handle);
    }
  }

  private spawnChild(slot: ChildSlot): void {
    const child = this.deps.forkFn(this.deps.childModulePath, [], {
      execArgv: this.deps.childExecArgv,
      env: this.deps.childEnv,
      detached: true,
      serialization: 'advanced',
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    });
    const record: ChildRecord = {
      child,
      slot,
      pid: child.pid,
      status: 'starting',
      current: null,
      tasksCompleted: 0,
      lastMemory: null,
      lastProcRssBytes: null,
      killTimer: null,
      taskTimeouts: [],
      taskIntervals: [],
    };
    this.children.push(record);
    this.log(
      `[conversion-pool] spawned pid=${child.pid ?? 'pending'} slot=${slot} children=${this.children.length}`
    );
    child.on('message', (message) =>
      this.onMessage(record, message as ChildToParentMessage)
    );
    child.on('exit', (code, signal) => this.onExit(record, code, signal));
    child.on('error', (error) => this.onError(record, error));
  }

  private onMessage(record: ChildRecord, message: ChildToParentMessage): void {
    if (message == null) return;
    record.pid = record.pid ?? record.child.pid;
    switch (message.kind) {
      case 'ready':
        if (record.status === 'starting') {
          record.status = 'idle';
          for (const hold of this.deps.notionCooldowns?.liveHolds() ?? []) {
            this.sendNotionHoldTo(record, hold);
          }
          if (this.draining && this.queue.length === 0) {
            this.retire(record);
            this.checkDrainDone();
          } else {
            this.maybeDispatch();
          }
        }
        return;
      case 'heartbeat':
        record.lastMemory = message.memory;
        return;
      case 'notion-hold':
        this.relayNotionHold(record, message);
        return;
      case 'progress':
        if (record.current?.taskId === message.taskId) {
          record.current.onProgress?.(message.step);
        }
        return;
      case 'result':
        this.completeTask(record, message.taskId, message.rssBytes, 'ok', () =>
          this.settle(record.current, 'resolve', message.value)
        );
        return;
      case 'error':
        this.completeTask(
          record,
          message.taskId,
          message.rssBytes,
          'error',
          () =>
            this.settle(
              record.current,
              'reject',
              rebuildTaskError(message.error)
            )
        );
        return;
      default:
        return;
    }
  }

  private completeTask(
    record: ChildRecord,
    taskId: number,
    rssBytes: number,
    outcome: 'ok' | 'error',
    settle: () => void
  ): void {
    if (record.current?.taskId !== taskId) return;
    this.logTaskEnd(record.current, outcome);
    this.clearTaskTimers(record);
    settle();
    record.current = null;
    record.status = 'idle';
    record.tasksCompleted += 1;
    this.afterTask(record, rssBytes);
  }

  // One line per task that ran, so a kill deadline can be set from measured
  // durations per lane instead of from the once-a-minute busy samples. A task
  // cut off by the run limit or the drain deadline is logged too: those are
  // the longest ones.
  private logTaskEnd(
    task: QueuedTask,
    outcome: 'ok' | 'error' | 'crashed' | 'terminated'
  ): void {
    if (task.startedAt == null || task.settled) return;
    const lane = laneName(task.lane);
    const at = this.now();
    this.log(
      `[conversion-pool] task lane=${lane} outcome=${outcome} run_ms=${at - task.startedAt} wait_ms=${task.startedAt - task.enqueuedAt}`
    );
  }

  private afterTask(record: ChildRecord, rssBytes: number): void {
    if (record.slot === 'chat-docx') {
      this.retire(record);
      if (this.draining) {
        this.checkDrainDone();
      } else {
        this.maybeDispatch();
      }
      return;
    }
    if (this.draining) {
      const next = this.takeNextTask(record);
      if (next == null) {
        this.retire(record);
        this.checkDrainDone();
      } else {
        this.dispatchTo(record, next);
      }
      return;
    }
    const overTaskBudget = record.tasksCompleted >= this.deps.recycleTasks;
    const overRss = rssBytes >= this.deps.retireRssBytes;
    if (overTaskBudget || overRss) {
      this.log(
        `[conversion-pool] retired pid=${record.pid ?? 'unknown'} reason=${overRss ? 'rss' : 'tasks'} tasks=${record.tasksCompleted} rss_mb=${Math.round(rssBytes / BYTES_PER_MB)}`
      );
      this.retire(record);
    }
    this.maybeDispatch();
  }

  private retire(record: ChildRecord): void {
    if (record.status === 'retiring') return;
    record.status = 'retiring';
    record.current = null;
    this.clearTaskTimers(record);
    try {
      if (record.child.connected) {
        record.child.send({ kind: 'retire' });
      }
    } catch {
      // Channel already closed; the exit handler cleans up.
    }
    record.killTimer = this.timers.setTimeoutFn(() => {
      this.forceKill(record);
    }, this.killGraceMs);
  }

  private forceKill(record: ChildRecord): void {
    if (record.pid != null) {
      this.killGroup(record.pid, 'SIGKILL');
    }
    try {
      record.child.kill('SIGKILL');
    } catch {
      // Already dead.
    }
  }

  private onError(record: ChildRecord, error: Error): void {
    this.warn(
      `[conversion-pool] child error pid=${record.pid ?? 'unknown'}: ${error.message}`
    );
    this.onExit(record, null, null);
  }

  private onExit(
    record: ChildRecord,
    code: number | null,
    signal: NodeJS.Signals | null
  ): void {
    const index = this.children.indexOf(record);
    if (index === -1) return;
    this.children.splice(index, 1);
    this.clearTaskTimers(record);
    if (record.killTimer != null) {
      this.timers.clearTimeoutFn(record.killTimer);
      record.killTimer = null;
    }
    const crashedTask = record.current;
    if (crashedTask != null && !crashedTask.settled) {
      this.logTaskEnd(crashedTask, 'crashed');
      this.log(
        `[conversion-pool] crashed pid=${record.pid ?? 'unknown'} exit=${code ?? 'null'} signal=${signal ?? 'null'}`
      );
      this.settle(
        crashedTask,
        'reject',
        new ConversionChildCrashedError({
          exitCode: code,
          signal,
          lastRssBytes: record.lastMemory?.rss ?? record.lastProcRssBytes,
          reason: 'conversion_process_crashed',
        })
      );
    }
    if (this.draining) {
      this.checkDrainDone();
    }
    this.maybeDispatch();
  }

  private settle(
    task: QueuedTask | null,
    outcome: 'resolve' | 'reject',
    valueOrError: unknown
  ): void {
    if (task == null || task.settled) return;
    task.settled = true;
    if (outcome === 'resolve') {
      task.resolve(valueOrError);
    } else {
      task.reject(valueOrError);
    }
  }

  private runLimitOf(task: QueuedTask): number | null {
    if (task.lane != null) return task.runLimitMs ?? null;
    return Math.min(task.runLimitMs ?? Infinity, this.uploadRunLimitMs);
  }

  // An upload given a runLimitMs would be refused here with
  // ConversionQueueRefusedError instead of reaching the worker_timeout path.
  private queueWaitLimitOf(task: QueuedTask): number | null {
    if (isChatDocxTask(task)) return CHAT_DOCX_QUEUE_WAIT_LIMIT_MS;
    return task.runLimitMs ?? null;
  }

  private refuseOverdueQueuedTasks(at: number): void {
    for (const task of [...this.queue]) {
      const limitMs = this.queueWaitLimitOf(task);
      if (limitMs == null) continue;
      const waitMs = at - task.enqueuedAt;
      if (waitMs < limitMs) continue;
      this.queue.splice(this.queue.indexOf(task), 1);
      this.warn(
        `[conversion-pool] queue-wait lane=${laneName(task.lane)} wait_ms=${waitMs} limit_ms=${limitMs}, refused before it ran`
      );
      this.settle(
        task,
        'reject',
        new ConversionQueueRefusedError('queue_wait', waitMs)
      );
    }
  }

  private stopOverdueTasks(): void {
    const at = this.now();
    this.refuseOverdueQueuedTasks(at);
    for (const record of [...this.children]) {
      const task = record.current;
      if (task?.startedAt == null) continue;
      const limitMs = this.runLimitOf(task);
      if (limitMs == null) continue;
      if (at - task.startedAt < limitMs) continue;
      this.stopTask(record, task, limitMs);
    }
  }

  private stopTask(
    record: ChildRecord,
    task: QueuedTask,
    limitMs: number
  ): void {
    if (record.current !== task || task.startedAt == null) return;
    const runMs = this.now() - task.startedAt;
    this.warn(
      `[conversion-pool] run-limit pid=${record.pid ?? 'unknown'} lane=${laneName(task.lane)} run_ms=${runMs} limit_ms=${limitMs}, killing it`
    );
    this.logTaskEnd(task, 'terminated');
    this.settle(task, 'reject', new ConversionTimedOutError(runMs));
    this.clearTaskTimers(record);
    record.current = null;
    record.status = 'retiring';
    this.forceKill(record);
  }

  private maintenanceTick(): void {
    this.stopOverdueTasks();
    for (const record of this.children) {
      if (record.pid == null) continue;
      const rss = this.readChildRss(record.pid);
      if (rss == null) continue;
      record.lastProcRssBytes = rss;
      if (rss >= this.deps.guardRssBytes) {
        // Log-only first: a follow-up flips this to a process-group kill once
        // the log confirms the ceiling is right (see conversionMemoryLimits.ts).
        this.warn(
          `[conversion-pool] rss-guard pid=${record.pid} rss_mb=${Math.round(rss / BYTES_PER_MB)} ceiling_mb=${Math.round(this.deps.guardRssBytes / BYTES_PER_MB)}`
        );
      }
    }
    this.ticksSinceMemoryLog += 1;
    const logEvery = Math.max(
      1,
      Math.round(MEMORY_LOG_INTERVAL_MS / this.rssPollMs)
    );
    if (this.ticksSinceMemoryLog >= logEvery) {
      this.ticksSinceMemoryLog = 0;
      this.logChildMemory();
    }
  }

  private logChildMemory(): void {
    for (const record of this.children) {
      const memory = record.lastMemory;
      if (memory == null) continue;
      this.log(
        `[memory.child] pid=${record.pid ?? 'unknown'} rss_mb=${Math.round(memory.rss / BYTES_PER_MB)} heap_used_mb=${Math.round(memory.heapUsed / BYTES_PER_MB)} external_mb=${Math.round(memory.external / BYTES_PER_MB)} tasks=${record.tasksCompleted} status=${record.status}`
      );
    }
  }

  private pumpDrain(): void {
    this.maybeDispatch();
    for (const record of [...this.children]) {
      if (record.status === 'idle') {
        this.retire(record);
      }
    }
    this.checkDrainDone();
  }

  private checkDrainDone(): void {
    if (!this.draining || this.drainResolve == null) return;
    const hasWork =
      this.queue.length > 0 ||
      this.children.some((c) => c.status === 'busy' || c.status === 'starting');
    if (hasWork) return;
    this.finishDrain();
  }

  private onDrainTimeout(): void {
    const termination = createWorkerTerminationError();
    for (const task of this.queue.splice(0)) {
      this.settle(task, 'reject', termination);
    }
    for (const record of [...this.children]) {
      if (record.current != null) {
        this.logTaskEnd(record.current, 'terminated');
      }
      this.settle(record.current, 'reject', termination);
      this.clearTaskTimers(record);
      record.current = null;
      this.forceKill(record);
    }
    this.log(
      '[conversion-pool] drain timeout — rejected in-flight conversions and killed child groups'
    );
    this.finishDrain();
  }

  private finishDrain(): void {
    this.stopRelayingNotionHolds?.();
    this.stopRelayingNotionHolds = null;
    if (this.drainTimer != null) {
      this.timers.clearTimeoutFn(this.drainTimer);
      this.drainTimer = null;
    }
    const resolve = this.drainResolve;
    this.drainResolve = null;
    for (const record of this.children) {
      if (record.status !== 'retiring') {
        this.retire(record);
      }
    }
    resolve?.();
  }
}

// Mirrors resolveConversionWorkerEntry: production forks the compiled .js with
// no tsx; a .ts caller (tests) forks conversionChild.ts through tsx. The V8
// old-gen cap is always applied via execArgv so it does not depend on the
// inherited (and deliberately stripped) NODE_OPTIONS.
export function resolveConversionChildEntry(callerFilename: string): {
  filename: string;
  execArgv: string[];
} {
  const dir = path.dirname(callerFilename);
  if (callerFilename.endsWith('.ts')) {
    return {
      filename: path.join(dir, 'conversionChild.ts'),
      execArgv: ['--require', 'tsx/cjs', CONVERSION_CHILD_MAX_OLD_SPACE_ARG],
    };
  }
  return {
    filename: path.join(dir, 'conversionChild.js'),
    execArgv: [CONVERSION_CHILD_MAX_OLD_SPACE_ARG],
  };
}

export function buildChildEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  // The 16G main-process heap ceiling travels in NODE_OPTIONS; a child must not
  // inherit it (it gets its own 1G cap via execArgv instead).
  delete env.NODE_OPTIONS;
  env.CONVERSION_CHILD = '1';
  // Distinguishes child connections in pg_stat_activity.application_name so the
  // connection budget is readable per role.
  env.PGAPPNAME = '2anki-conversion-child';
  // A child owns a tiny pool; min 0 so an idle child holds nothing, max 3 so a
  // conversion's handful of concurrent repositories never starve.
  env.DATABASE_POOL_MIN = '0';
  env.DATABASE_POOL_MAX = '3';
  return env;
}
