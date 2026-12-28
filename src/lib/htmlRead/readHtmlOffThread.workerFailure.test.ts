import { EventEmitter } from 'node:events';

import { HtmlTooLargeToParseError } from '../parser/htmlTooLargeToParse';
import type { HtmlReadReply, HtmlReadRequest } from './readHtmlOffThread';

type Answer = (worker: FakeWorker, request: HtmlReadRequest) => void;

const answers: Answer[] = [];
const started: FakeWorker[] = [];

class FakeWorker extends EventEmitter {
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

vi.mock('node:worker_threads', () => ({ Worker: FakeWorker }));

type Pool = typeof import('./readHtmlOffThread');
let readHtmlOffThread: Pool['readHtmlOffThread'];
let HTML_READ_WORKER_HEAP_MB: Pool['HTML_READ_WORKER_HEAP_MB'];

describe('readHtmlOffThread when a worker fails', () => {
  beforeAll(async () => {
    ({ readHtmlOffThread, HTML_READ_WORKER_HEAP_MB } =
      await import('./readHtmlOffThread'));
  });

  beforeEach(() => {
    answers.length = 0;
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
