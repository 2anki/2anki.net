import { vi } from 'vitest';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  ConversionProcessPool,
  ForkFn,
  PooledChild,
  buildChildEnv,
  resolveConversionChildEntry,
} from './conversionProcessPool';
import { pinConversionTaskInput } from './conversionTaskInput';
import { ANONYMOUS_CARD_CAP } from './limits';
import CardOption from './parser/Settings/CardOption';
import Workspace from './parser/WorkSpace';
import type { UploadedFile } from './storage/types';
import type { UploadGenerationResult } from '../usecases/uploads/uploadGenerationTypes';

vi.setConfig({ testTimeout: 60_000 });

const realFork: ForkFn = (modulePath, args, options) =>
  fork(modulePath, args, options) as unknown as PooledChild;

function markdownDeck(cardCount: number): UploadedFile {
  const lines = Array.from(
    { length: cardCount },
    (_, i) => `- Question ${i}\n  - Answer ${i}`
  );
  const buffer = Buffer.from(lines.join('\n'));
  return {
    fieldname: 'file',
    originalname: 'deck.md',
    encoding: '7bit',
    mimetype: 'text/markdown',
    size: buffer.length,
    destination: '',
    filename: 'stored-deck.md',
    path: '',
    key: 'key-deck.md',
    buffer,
    stream: null as never,
  };
}

describe('an upload task in the real conversion child entry', () => {
  const entry = resolveConversionChildEntry(
    path.join(__dirname, 'conversionPool.ts')
  );
  const pool = new ConversionProcessPool({
    forkFn: realFork,
    childModulePath: entry.filename,
    childExecArgv: entry.execArgv,
    childEnv: buildChildEnv({ ...process.env, SKIP_CREATE_DECK: 'true' }),
    maxChildren: 1,
    recycleTasks: 1_000,
    retireRssBytes: 8_000_000_000,
    guardRssBytes: 16_000_000_000,
    killGraceMs: 2_000,
    rssPollMs: 60_000,
  });
  const workspaces: Workspace[] = [];

  beforeAll(() => pool.start());

  afterAll(async () => {
    await pool.shutdown(2_000);
    for (const workspace of workspaces) {
      fs.rmSync(workspace.location, { recursive: true, force: true });
    }
  });

  it('returns the whole card count of a signed-out deck over the cap across IPC', async () => {
    const cardCount = ANONYMOUS_CARD_CAP + 19;
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const pinned = await pinConversionTaskInput({
      paying: false,
      files: [markdownDeck(cardCount)],
      settings: new CardOption(CardOption.LoadDefaultOptions()),
      workspace,
      enqueuedAt: 0,
      userId: null,
    });
    try {
      const result = (await pool.runTask({
        type: 'upload',
        task: pinned.task,
      })) as UploadGenerationResult;

      if (!result.ok) throw new Error(result.error.message);
      const delivered =
        result.packages.reduce((sum, pkg) => sum + pkg.cardCount, 0) +
        (result.cardsHeldBack ?? 0);
      expect(delivered).toBe(cardCount);
      expect(result.packages).toHaveLength(1);
      expect(result.packages[0]).toMatchObject({
        name: expect.stringMatching(/\.apkg$/),
        cardCount: expect.any(Number),
      });
    } finally {
      await pinned.cleanup();
    }
  });
});
