import { vi } from 'vitest';
import { fork } from 'node:child_process';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  ConversionProcessPool,
  ForkFn,
  PooledChild,
  ProcessPoolDeps,
  buildChildEnv,
  resolveConversionChildEntry,
} from './conversionProcessPool';
import {
  ConversionChildCrashedError,
  ConversionTimedOutError,
  isConversionOutOfMemoryError,
} from './workerTermination';
import { NotionTokenCooldowns } from '../services/NotionService/helpers/notionTokenCooldown';
import { CHAT_DOCX_RUN_LIMIT_MS } from './conversionPool';
import {
  TEXT_AFTER_THE_PICTURE,
  wordDocumentWithPicture,
} from '../test/fakes/wordDocumentWithPicture';
import {
  wordDocumentInflatingPastItsDeclaredSize,
  wordDocumentWithEntryNamed,
  wordDocumentWithText,
} from '../test/fakes/chatWordDocuments';
import { MAX_REQUEST_PARSE_CHARS } from '../usecases/chat/chatAttachmentLimits';
import { MAX_DOCX_DECLARED_INFLATED_BYTES } from '../infrastracture/adapters/fileConversion/docxArchiveLimits';

vi.setConfig({ testTimeout: 60_000 });

const fixturePath = path.join(
  __dirname,
  '../test/fixtures/conversionChildFixture.ts'
);

const realFork: ForkFn = (modulePath, args, options) =>
  fork(modulePath, args, options) as unknown as PooledChild;

function makeRealPool(
  maxChildren = 2,
  heapArgs: string[] = [],
  overrides: Partial<ProcessPoolDeps> = {}
) {
  return new ConversionProcessPool({
    forkFn: realFork,
    childModulePath: fixturePath,
    childExecArgv: ['--require', 'tsx/cjs', ...heapArgs],
    childEnv: { ...process.env },
    maxChildren,
    recycleTasks: 1_000,
    retireRssBytes: 8_000_000_000,
    guardRssBytes: 16_000_000_000,
    killGraceMs: 2_000,
    rssPollMs: 60_000,
    ...overrides,
  });
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntil(
  predicate: () => boolean,
  budgetMs = 5_000,
  stepMs = 100
): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await delay(stepMs);
  }
  return predicate();
}

describe('conversion child (real fork)', () => {
  let pool: ConversionProcessPool;

  beforeAll(() => {
    pool = makeRealPool();
    pool.start();
  });

  afterAll(async () => {
    await pool.shutdown(5_000);
  });

  it('round-trips a Buffer through advanced IPC serialization', async () => {
    const result = await pool.runTask({
      type: 'echo',
      value: Buffer.from('hello-bytes'),
    });
    expect(Buffer.isBuffer(result)).toBe(true);
    expect((result as Buffer).toString()).toBe('hello-bytes');
  });

  it('round-trips an object instance as plain data', async () => {
    class Sample {
      constructor(
        readonly a: number,
        readonly b: string
      ) {}
    }
    const result = await pool.runTask({
      type: 'echo',
      value: new Sample(7, 'x'),
    });
    expect(result).toEqual({ a: 7, b: 'x' });
  });

  it('delivers progress steps in order over IPC', async () => {
    const steps: string[] = [];
    const result = await pool.runTask(
      { type: 'progress', value: 'done', steps: ['one', 'two', 'three'] },
      (step) => steps.push(step)
    );
    expect(steps).toEqual(['one', 'two', 'three']);
    expect(result).toBe('done');
  });

  it('rejects a crashed task and recovers for the next one', async () => {
    await expect(pool.runTask({ type: 'crash' })).rejects.toBeInstanceOf(
      ConversionChildCrashedError
    );
    const recovered = await pool.runTask({
      type: 'echo',
      value: 'after-crash',
    });
    expect(recovered).toBe('after-crash');
  });

  it('does not call a crash that exited on its own an out-of-memory one', async () => {
    const crash = await pool.runTask({ type: 'crash' }).catch((e) => e);
    expect(isConversionOutOfMemoryError(crash)).toBe(false);
  });
});

describe('conversion child out of memory', () => {
  it('rejects a task that runs the child out of heap as out of memory', async () => {
    const pool = makeRealPool(1, ['--max-old-space-size=32']);
    pool.start();
    try {
      const error = await pool
        .runTask({ type: 'exhaust-heap' })
        .catch((e) => e);
      expect(error).toBeInstanceOf(ConversionChildCrashedError);
      expect(isConversionOutOfMemoryError(error)).toBe(true);
    } finally {
      await pool.shutdown(2_000);
    }
  });
});

describe('conversion child upload run limit (real fork)', () => {
  it('fails a hung upload and reaps what it spawned', async () => {
    const pool = makeRealPool(1, [], {
      uploadRunLimitMs: 2_000,
      rssPollMs: 100,
    });
    pool.start();
    try {
      const grandchildPid = (await pool.runTask({
        type: 'spawn-grandchild',
      })) as number;

      await expect(pool.runTask({ type: 'hang' })).rejects.toBeInstanceOf(
        ConversionTimedOutError
      );

      expect(await waitUntil(() => !isAlive(grandchildPid), 8_000)).toBe(true);
    } finally {
      await pool.shutdown(2_000);
    }
  });
});

describe('conversion child process-group kill', () => {
  it('reaps a spawned grandchild when the group is force-killed', async () => {
    const pool = makeRealPool(1);
    pool.start();
    const grandchildPid = (await pool.runTask({
      type: 'spawn-grandchild',
    })) as number;
    expect(typeof grandchildPid).toBe('number');
    expect(isAlive(grandchildPid)).toBe(true);

    // Keep the child busy so the drain cannot complete gracefully; the timeout
    // forces a process-group SIGKILL, which must take the grandchild with it.
    pool.runTask({ type: 'hang' }).catch(() => {});
    await pool.shutdown(500);

    const reaped = await waitUntil(() => !isAlive(grandchildPid), 8_000);
    expect(reaped).toBe(true);
  });
});

describe('Notion 429 holds across conversion children (real fork)', () => {
  let pool: ConversionProcessPool;
  let parentCooldowns: NotionTokenCooldowns;

  beforeAll(() => {
    parentCooldowns = new NotionTokenCooldowns();
    pool = makeRealPool(2, [], { notionCooldowns: parentCooldowns });
    pool.start();
  });

  afterAll(async () => {
    await pool.shutdown(5_000);
  });

  async function remainingInEachChild(token: string) {
    const remainingByPid = new Map<number, number>();
    for (let round = 0; round < 20 && remainingByPid.size < 2; round++) {
      const answers = (await Promise.all([
        pool.runTask({ type: 'notion-remaining', token, ms: 200 }),
        pool.runTask({ type: 'notion-remaining', token, ms: 200 }),
      ])) as Array<{ pid: number; remainingMs: number }>;
      for (const answer of answers) {
        remainingByPid.set(answer.pid, answer.remainingMs);
      }
    }
    return [...remainingByPid].map(([pid, remainingMs]) => ({
      pid,
      remainingMs,
    }));
  }

  it('holds the parent and every other child when one child meets a 429', async () => {
    await Promise.all([
      pool.runTask({ type: 'notion-hold', token: 'child-token', ms: 30_000 }),
      pool.runTask({ type: 'echo', value: 'keeps a second child up' }),
    ]);

    const answers = await remainingInEachChild('child-token');

    expect(
      parentCooldowns.forToken('child-token').remainingMs()
    ).toBeGreaterThan(20_000);
    expect(new Set(answers.map((answer) => answer.pid)).size).toBe(2);
    for (const answer of answers) {
      expect(answer.remainingMs).toBeGreaterThan(20_000);
    }
  });

  it('holds every child when a read in the parent meets a 429', async () => {
    parentCooldowns.forToken('parent-token').holdFor(30_000, '[test]');

    const answers = await remainingInEachChild('parent-token');

    expect(new Set(answers.map((answer) => answer.pid)).size).toBe(2);
    for (const answer of answers) {
      expect(answer.remainingMs).toBeGreaterThan(20_000);
    }
  });

  it('leaves other tokens free in every child', async () => {
    const answers = await remainingInEachChild('untouched-token');

    expect(answers.map((answer) => answer.remainingMs)).toEqual([0, 0]);
  });
});

describe('chat Word conversion in the real conversion child entry', () => {
  const MB = 1024 * 1024;
  const chatLane = { kind: 'chat-docx' as const, owner: 'owner-a' };
  const entry = resolveConversionChildEntry(
    path.join(__dirname, 'conversionPool.ts')
  );
  const realChildEntry = {
    childModulePath: entry.filename,
    childExecArgv: entry.execArgv,
    childEnv: buildChildEnv(process.env),
  };
  const pool = makeRealPool(1, [], realChildEntry);
  const tightHeadroomPool = makeRealPool(1, [], {
    ...realChildEntry,
    chatDocxRssHeadroomBytes: 64 * MB,
  });

  const convertIn = (
    target: ConversionProcessPool,
    data: Buffer,
    runLimitMs = CHAT_DOCX_RUN_LIMIT_MS
  ) =>
    target.runTask(
      {
        type: 'docx-html',
        data,
        maxHtmlChars: MAX_REQUEST_PARSE_CHARS,
      },
      undefined,
      chatLane,
      runLimitMs
    );

  const convert = (data: Buffer) => convertIn(pool, data);

  beforeAll(() => {
    pool.start();
    tightHeadroomPool.start();
  });
  afterAll(() =>
    Promise.all([pool.shutdown(5_000), tightHeadroomPool.shutdown(5_000)])
  );

  it('answers the HTML of a Word document from the child the pool forks in production', async () => {
    const html = await convert(wordDocumentWithPicture(1024 * 1024));

    expect(html).toBe(`<p><img src="" /></p><p>${TEXT_AFTER_THE_PICTURE}</p>`);
  });

  it('reads a Word document that holds an entry named __proto__', async () => {
    const html = await convert(
      wordDocumentWithEntryNamed('__proto__', 'Text beside the odd entry')
    );

    expect(html).toBe('<p>Text beside the odd entry</p>');
  });

  it('kills the child from the parent when a Word body inflates past its headroom', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bomb = wordDocumentInflatingPastItsDeclaredSize(256 * MB);
    expect(bomb.length).toBeLessThan(2 * MB);

    await expect(convertIn(tightHeadroomPool, bomb)).rejects.toBeInstanceOf(
      ConversionChildCrashedError
    );
  });

  it('converts the next Word document in a fresh child after the parent killed the last one', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stillInflating = wordDocumentInflatingPastItsDeclaredSize(256 * MB);

    await expect(convertIn(pool, stillInflating, 50)).rejects.toBeInstanceOf(
      ConversionTimedOutError
    );

    await expect(convert(wordDocumentWithText('Kinetics notes'))).resolves.toBe(
      '<p>Kinetics notes</p>'
    );
  });

  it('refuses a Word document that declares more text than the ceiling before inflating it', async () => {
    const declaresTooMuch = wordDocumentInflatingPastItsDeclaredSize(
      1024,
      MAX_DOCX_DECLARED_INFLATED_BYTES + 1
    );

    await expect(convert(declaresTooMuch)).rejects.toThrow(/^docx_too_large: /);
  });

  it('sends back no more HTML than the request parse cap', async () => {
    const html = await convert(
      wordDocumentWithText('b'.repeat(MAX_REQUEST_PARSE_CHARS + 1_000))
    );

    expect(html).toHaveLength(MAX_REQUEST_PARSE_CHARS);
  });
});
