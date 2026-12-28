import { EventEmitter } from 'node:events';

import { onTestFinished, vi, type Mock } from 'vitest';

import {
  ConversionProcessPool,
  type PooledChild,
} from '../../lib/conversionProcessPool';
import {
  resetConversionPoolForTesting,
  useConversionPoolForTesting,
} from '../../lib/conversionPool';
import {
  createConversionChildHandler,
  type ConversionChildRunners,
} from '../../lib/conversionChildHandler';
import {
  serializeTaskError,
  type ParentToChildMessage,
} from '../../lib/conversionChildProtocol';
import { convertDocxToHTMLWithoutImages } from '../../infrastracture/adapters/fileConversion/convertDocxToHTML';

export type ChildTasks = Mock<(payload: unknown) => void>;

export interface InProcessChildren {
  childTasks: ChildTasks;
  pool: ConversionProcessPool;
  poolLines: string[];
}

const MB = 1024 * 1024;

const notThisTask = () => Promise.reject(new Error('not a Word task'));

class InProcessChild extends EventEmitter {
  connected = true;

  constructor(
    readonly pid: number,
    private readonly handle: (payload: unknown) => Promise<unknown>
  ) {
    super();
    setImmediate(() => this.emit('message', { kind: 'ready' }));
  }

  send(message: ParentToChildMessage): boolean {
    if (message.kind === 'task') {
      this.handle(message.payload).then(
        (value) =>
          this.emit('message', {
            kind: 'result',
            taskId: message.taskId,
            rssBytes: 0,
            value,
          }),
        (error: unknown) =>
          this.emit('message', {
            kind: 'error',
            taskId: message.taskId,
            rssBytes: 0,
            error: serializeTaskError(error),
          })
      );
    }
    if (message.kind === 'retire') this.exit(0, null);
    return true;
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.exit(null, typeof signal === 'string' ? signal : 'SIGKILL');
    return true;
  }

  disconnect(): void {
    this.connected = false;
  }

  private exit(code: number | null, signal: NodeJS.Signals | null): void {
    if (!this.connected) return;
    this.connected = false;
    setImmediate(() => this.emit('exit', code, signal));
  }
}

// A real ConversionProcessPool whose forked children are stand-ins that run
// each task through the child's own handler in this process, so the pool's
// scheduling, lanes and limits all apply.
export function conversionChildInProcess(
  runDocxToHtml: (data: Buffer) => Promise<string> = (data) =>
    convertDocxToHTMLWithoutImages(data),
  runUpload: ConversionChildRunners['runUpload'] = notThisTask
): InProcessChildren {
  const childTasks: ChildTasks = vi.fn();
  const handle = createConversionChildHandler({
    runConversion: notThisTask,
    runUpload,
    runDocxToHtml,
  });
  let nextPid = 4000;
  const poolLines: string[] = [];
  const pool = new ConversionProcessPool({
    forkFn: () => {
      const child = new InProcessChild(++nextPid, (payload) => {
        childTasks(payload);
        return handle(payload, () => {});
      });
      return child as unknown as PooledChild;
    },
    childModulePath: 'in-process',
    childExecArgv: [],
    childEnv: {},
    maxChildren: 1,
    recycleTasks: 50,
    retireRssBytes: 1024 * MB,
    guardRssBytes: 2048 * MB,
    readChildRss: () => 100 * MB,
    killGroupFn: () => {},
    log: (line) => poolLines.push(line),
    warn: (line) => poolLines.push(line),
  });
  useConversionPoolForTesting(pool);
  onTestFinished(() => {
    resetConversionPoolForTesting();
  });
  return { childTasks, pool, poolLines };
}

export function crashedConversionChild(): InProcessChildren {
  return conversionChildInProcess(() =>
    Promise.reject(new Error('the conversion child exited'))
  );
}

export interface Gate {
  open: () => void;
  opened: Promise<void>;
}

export function gate(): Gate {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}
