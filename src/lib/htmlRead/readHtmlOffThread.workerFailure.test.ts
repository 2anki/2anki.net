import { EventEmitter } from 'node:events';

import {
  HtmlNestedTooDeeplyError,
  HtmlTooLargeToParseError,
} from '../parser/htmlTooLargeToParse';
import type { HtmlReadReply, HtmlReadRequest } from './readHtmlOffThread';

type Answer = (worker: FakeWorker, request: HtmlReadRequest) => void;

const SHORT_LIMIT_MS = 20;
const answers: Answer[] = [];
const started: FakeWorker[] = [];
const hung: FakeWorker[] = [];

class FakeWorker extends EventEmitter {
  terminated = false;

  constructor(
    readonly filename: string,
    readonly options: { resourceLimits?: { maxOldGenerationSizeMb?: number } }
  ) {
    super();
    started.push(this);
    setImmediate(() => this.reply({ type: 'ready' }));
  }

  reply(message: HtmlReadReply): void {
    this.emit('message', message);
  }

  postMessage(request: HtmlReadRequest): void {
    const answer = answers.shift() ?? answerWithText;
    setImmediate(() => answer(this, request));
  }

  unref(): void {}

  terminate(): Promise<number> {
    this.terminated = true;
    setImmediate(() => this.emit('exit', 1));
    return Promise.resolve(1);
  }
}

function answerWithText(worker: FakeWorker, request: HtmlReadRequest): void {
  worker.reply({ type: 'done', id: request.id, value: 'read' });
}

function runOutOfMemory(worker: FakeWorker): void {
  const failure: NodeJS.ErrnoException = new Error('worker out of memory');
  failure.code = 'ERR_WORKER_OUT_OF_MEMORY';
  worker.emit('error', failure);
  worker.emit('exit', 1);
}

function exitMidRead(worker: FakeWorker): void {
  worker.emit('exit', 1);
}

function neverAnswer(worker: FakeWorker): void {
  hung.push(worker);
}

vi.mock('node:worker_threads', () => ({ Worker: FakeWorker }));

type Pool = typeof import('./readHtmlOffThread');
let readHtmlOffThread: Pool['readHtmlOffThread'];
let runningHtmlReadWorkers: Pool['runningHtmlReadWorkers'];
let HTML_READ_WORKERS: Pool['HTML_READ_WORKERS'];
let HTML_READ_WORKER_HEAP_MB: Pool['HTML_READ_WORKER_HEAP_MB'];

describe('readHtmlOffThread when a worker fails', () => {
  beforeAll(async () => {
    ({
      readHtmlOffThread,
      runningHtmlReadWorkers,
      HTML_READ_WORKERS,
      HTML_READ_WORKER_HEAP_MB,
    } = await import('./readHtmlOffThread'));
  });

  beforeEach(() => {
    answers.length = 0;
    hung.length = 0;
    for (const worker of started) worker.emit('exit', 1);
    expect(runningHtmlReadWorkers()).toBe(0);
  });

  it('stops the worker of each read over the time limit and is back to the pool size once they exit', async () => {
    answers.push(neverAnswer, neverAnswer);

    const settled = await Promise.allSettled([
      readHtmlOffThread('previewText', '<p>a</p>', 'user:1', SHORT_LIMIT_MS),
      readHtmlOffThread('previewText', '<p>b</p>', 'user:1', SHORT_LIMIT_MS),
      readHtmlOffThread('census', '<p>c</p>', 'user:1'),
      readHtmlOffThread('previewText', '<p>d</p>', 'user:1'),
    ]);

    expect(settled).toMatchObject([
      { status: 'rejected', reason: expect.any(HtmlNestedTooDeeplyError) },
      { status: 'rejected', reason: expect.any(HtmlNestedTooDeeplyError) },
      { status: 'fulfilled', value: 'read' },
      { status: 'fulfilled', value: 'read' },
    ]);
    expect(hung).toHaveLength(2);
    expect(hung.map((worker) => worker.terminated)).toEqual([true, true]);
    await vi.waitFor(() =>
      expect(runningHtmlReadWorkers()).toBeLessThanOrEqual(HTML_READ_WORKERS)
    );
  });

  it('refuses a read whose worker runs out of memory as too large to parse', async () => {
    answers.push(runOutOfMemory);

    await expect(
      readHtmlOffThread('previewText', '<p>a</p>', 'user:1')
    ).rejects.toBeInstanceOf(HtmlTooLargeToParseError);
  });

  it('rejects a read whose worker exits mid-read and reads the next one in a new worker', async () => {
    answers.push(exitMidRead);
    const workersBefore = started.length;

    await expect(
      readHtmlOffThread('previewText', '<p>a</p>', 'user:1')
    ).rejects.toThrow('html read worker exited');
    await expect(
      readHtmlOffThread('previewText', '<p>b</p>', 'user:1')
    ).resolves.toBe('read');
    expect(started.length).toBe(workersBefore + 2);
  });

  it('starts each worker under a heap limit of half a gigabyte', async () => {
    await readHtmlOffThread('previewText', '<p>a</p>', 'user:1');

    expect(HTML_READ_WORKER_HEAP_MB).toBe(512);
    expect(started[started.length - 1].options.resourceLimits).toEqual({
      maxOldGenerationSizeMb: HTML_READ_WORKER_HEAP_MB,
    });
  });
});
