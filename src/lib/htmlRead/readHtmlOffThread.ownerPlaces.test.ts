import { EventEmitter } from 'node:events';

import { AI_FILE_CONCURRENCY } from '../claude/aiFileConcurrency';
import { HtmlNestedTooDeeplyError } from '../parser/htmlTooLargeToParse';
import type { HtmlReadReply, HtmlReadRequest } from './readHtmlOffThread';

type Answer = (worker: FakeWorker, request: HtmlReadRequest) => void;

const answers: Answer[] = [];
let workersStayQuiet = false;
const started: FakeWorker[] = [];

class FakeWorker extends EventEmitter {
  terminated = false;

  constructor() {
    super();
    started.push(this);
    if (!workersStayQuiet) setImmediate(() => this.reply({ type: 'ready' }));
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

function exitMidRead(worker: FakeWorker): void {
  worker.emit('exit', 1);
}

function neverAnswer(): void {}

vi.mock('node:worker_threads', () => ({ Worker: FakeWorker }));
vi.mock('node:timers', () => ({
  setTimeout: (run: () => void, ms: number) => globalThis.setTimeout(run, ms),
  clearTimeout: (timer: NodeJS.Timeout) => globalThis.clearTimeout(timer),
}));

type Pool = typeof import('./readHtmlOffThread');
let pool: Pool;

beforeAll(async () => {
  pool = await import('./readHtmlOffThread');
});

beforeEach(() => {
  answers.length = 0;
  workersStayQuiet = false;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('readHtmlOffThread owner cap', () => {
  it('lets one owner read two decks of AI files at once', () => {
    expect(pool.HTML_READ_OWNER_LIMIT).toBeGreaterThanOrEqual(
      2 * AI_FILE_CONCURRENCY
    );
  });

  it('reads three Claude deck files and a chat attachment for one owner at once', async () => {
    const reads = [
      ...Array.from({ length: AI_FILE_CONCURRENCY }, (_, i) =>
        pool.readHtmlOffThread('claudeDocument', `<p>${i}</p>`, 'user:7')
      ),
      pool.readHtmlOffThread('attachmentText', '<p>chat</p>', 'user:7'),
    ];

    const settled = await Promise.allSettled(reads);

    expect(settled.map((s) => s.status)).toEqual(
      Array.from({ length: AI_FILE_CONCURRENCY + 1 }, () => 'fulfilled')
    );
  });

  it('reads two decks of Claude files and a chat attachment for one owner at once', async () => {
    const reads = [
      ...Array.from({ length: 2 * AI_FILE_CONCURRENCY }, (_, i) =>
        pool.readHtmlOffThread('claudeDocument', `<p>${i}</p>`, 'user:8')
      ),
      pool.readHtmlOffThread('attachmentText', '<p>chat</p>', 'user:8'),
    ];

    const settled = await Promise.allSettled(reads);

    expect(settled.map((s) => s.status)).toEqual(
      Array.from({ length: 2 * AI_FILE_CONCURRENCY + 1 }, () => 'fulfilled')
    );
  });
});

describe('readHtmlOffThread gives back an owner place', () => {
  it('after reads whose worker exits mid-read', async () => {
    for (let i = 0; i < pool.HTML_READ_OWNER_LIMIT; i++) {
      answers.push(exitMidRead);
    }
    const failed = Array.from({ length: pool.HTML_READ_OWNER_LIMIT }, () =>
      pool.readHtmlOffThread('attachmentText', '<p>a</p>', 'user:1')
    );

    const settled = await Promise.allSettled(failed);

    expect(settled.map((s) => s.status)).toEqual(
      Array.from({ length: pool.HTML_READ_OWNER_LIMIT }, () => 'rejected')
    );
    await expect(
      pool.readHtmlOffThread('attachmentText', '<p>b</p>', 'user:1')
    ).resolves.toBe('read');
  });

  it('after reads that run past the time limit', async () => {
    for (let i = 0; i < pool.HTML_READ_OWNER_LIMIT; i++) {
      answers.push(neverAnswer);
    }
    const slow = Array.from({ length: pool.HTML_READ_OWNER_LIMIT }, () =>
      pool.readHtmlOffThread('attachmentText', '<p>a</p>', 'user:2', 20)
    );

    const settled = await Promise.allSettled(slow);

    expect(
      settled.map((s) =>
        s.status === 'rejected' && s.reason instanceof HtmlNestedTooDeeplyError
          ? 'timed out'
          : s.status
      )
    ).toEqual(
      Array.from({ length: pool.HTML_READ_OWNER_LIMIT }, () => 'timed out')
    );
    await expect(
      pool.readHtmlOffThread('attachmentText', '<p>b</p>', 'user:2')
    ).resolves.toBe('read');
  });
});

describe('readHtmlOffThread when a worker never starts', () => {
  it('stops the worker and refuses its waiting reads, then reads in a new one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      for (const worker of started) worker.emit('exit', 1);
      workersStayQuiet = true;
      const before = started.length;
      const stuck = pool.readHtmlOffThread(
        'attachmentText',
        '<p>a</p>',
        'user:3'
      );
      const outcome = stuck.then(
        () => 'resolved',
        (error: Error) => error.message
      );

      await vi.advanceTimersByTimeAsync(pool.HTML_READ_WORKER_START_MS + 1);

      await expect(outcome).resolves.toBe('html read worker did not start');
      expect(started.slice(before).every((w) => w.terminated)).toBe(true);
      workersStayQuiet = false;
      await expect(
        pool.readHtmlOffThread('attachmentText', '<p>b</p>', 'user:3')
      ).resolves.toBe('read');
    } finally {
      vi.useRealTimers();
    }
  });
});
