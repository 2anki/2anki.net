import { vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import knex, { Knex } from 'knex';

import DownloadRepository from '../../data_layer/DownloadRepository';
import DownloadService from '../../services/DownloadService';
import type StorageHandler from '../../lib/storage/StorageHandler';
import type { MergeResult, MergeSource } from '../../lib/anki/mergeDecks';
import { MergeQueueFullError } from '../../lib/anki/mergeDecks';
import { findSelectionFile } from '../../lib/download/deckSelectionFiles';
import { openDownload } from '../../lib/download/spoolLedger';
import {
  BuildDeckSelectionUseCase,
  forgetDeckSelectionCooldownsForTesting,
  MERGE_UNPACKED_MAX_BYTES,
  MERGE_WORKING_COPIES,
  MERGED_PARENT_DECK,
  SPOOL_MAX_BYTES,
  type CombineDecks,
} from './BuildDeckSelectionUseCase';

const OWNER = '7';
const NO_COOLDOWN = { cooldownMs: 0 };

function storageWith(objects: Record<string, string>): StorageHandler {
  return {
    getObjectSize: vi.fn(async (key: string) => objects[key]?.length),
    getFileStream: vi.fn(async (key: string) => ({
      body: Readable.from([Buffer.from(objects[key])]),
      contentLength: objects[key].length,
    })),
  } as unknown as StorageHandler;
}

describe('BuildDeckSelectionUseCase', () => {
  let db: Knex;
  let service: DownloadService;
  let spoolBase: string;

  beforeEach(async () => {
    spoolBase = fs.mkdtempSync(path.join(os.tmpdir(), 'selection-usecase-'));
    process.env.WORKSPACE_BASE = spoolBase;
    vi.spyOn(console, 'info').mockImplementation(() => {});
    forgetDeckSelectionCooldownsForTesting();
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('uploads', (table) => {
      table.integer('owner');
      table.string('key');
      table.string('filename');
    });
    await db('uploads').insert([
      { owner: 7, key: 'a.apkg', filename: 'Biology.apkg' },
      { owner: 7, key: 'b.apkg', filename: 'Pharmacology.apkg' },
    ]);
    service = new DownloadService(new DownloadRepository(db));
  });

  afterEach(async () => {
    await db.destroy();
    fs.rmSync(spoolBase, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  const storage = () => storageWith({ 'a.apkg': 'aaa', 'b.apkg': 'bbb' });

  it('hands each spooled deck and its name to the combiner under the 2anki parent', async () => {
    const seen: { parent: string; sources: MergeSource[]; bytes: string[] }[] =
      [];
    const combine: CombineDecks = async (outPath, parent, sources) => {
      seen.push({
        parent,
        sources,
        bytes: sources.map((source) => fs.readFileSync(source.path, 'utf8')),
      });
      fs.writeFileSync(outPath, 'combined');
      return sources.map((_, index) => ({
        index,
        status: 'merged',
        notes: 1,
        duplicates: 0,
      }));
    };
    const useCase = new BuildDeckSelectionUseCase(
      service,
      storage(),
      combine,
      () => false
    );

    const outcome = await useCase.execute(
      OWNER,
      ['a.apkg', 'b.apkg'],
      'merged'
    );

    expect(outcome).toMatchObject({
      kind: 'ready',
      filename: '2anki-2-decks.apkg',
      bytes: 'combined'.length,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0].parent).toBe(MERGED_PARENT_DECK);
    expect(seen[0].sources.map((source) => source.name)).toEqual([
      'Biology',
      'Pharmacology',
    ]);
    expect(seen[0].bytes).toEqual(['aaa', 'bbb']);
  });

  it('lists a deck the combiner refused as unreadable and keeps the rest', async () => {
    await db('uploads').insert({
      owner: 7,
      key: 'c.apkg',
      filename: 'Chemistry.apkg',
    });
    const combine: CombineDecks = async (outPath, _parent, sources) => {
      fs.writeFileSync(outPath, 'combined');
      return sources.map((_, index): MergeResult =>
        index === 1
          ? { index, status: 'refused', reason: 'collection has triggers' }
          : { index, status: 'merged', notes: 1, duplicates: 0 }
      );
    };
    const useCase = new BuildDeckSelectionUseCase(
      service,
      storageWith({ 'a.apkg': 'aaa', 'b.apkg': 'bbb', 'c.apkg': 'ccc' }),
      combine,
      () => false
    );

    const outcome = await useCase.execute(
      OWNER,
      ['a.apkg', 'b.apkg', 'c.apkg'],
      'merged'
    );

    expect(outcome).toMatchObject({
      kind: 'ready',
      filename: '2anki-2-decks.apkg',
      included: [
        { key: 'a.apkg', name: 'Biology' },
        { key: 'c.apkg', name: 'Chemistry' },
      ],
      missing: [{ key: 'b.apkg', name: 'Pharmacology', reason: 'unreadable' }],
    });
  });

  it('downloads nothing when only one deck could be combined', async () => {
    const combine: CombineDecks = async (outPath, _parent, sources) => {
      fs.writeFileSync(outPath, 'combined');
      return sources.map((_, index): MergeResult =>
        index === 0
          ? { index, status: 'merged', notes: 1, duplicates: 0 }
          : { index, status: 'refused', reason: 'collection has triggers' }
      );
    };
    const useCase = new BuildDeckSelectionUseCase(
      service,
      storage(),
      combine,
      () => false
    );

    const outcome = await useCase.execute(
      OWNER,
      ['a.apkg', 'b.apkg'],
      'merged'
    );

    expect(outcome).toEqual({
      kind: 'nothing_to_download',
      missing: [{ key: 'b.apkg', name: 'Pharmacology', reason: 'unreadable' }],
    });
    expect(fs.readdirSync(path.join(spoolBase, 'download-spool'))).toEqual([]);
  });

  it('answers busy without reading storage when the combine queue is full', async () => {
    const store = storage();
    const combine = vi.fn<CombineDecks>();
    const useCase = new BuildDeckSelectionUseCase(
      service,
      store,
      combine,
      () => true
    );

    const outcome = await useCase.execute(
      OWNER,
      ['a.apkg', 'b.apkg'],
      'merged'
    );

    expect(outcome).toEqual({ kind: 'busy' });
    expect(store.getObjectSize).not.toHaveBeenCalled();
    expect(combine).not.toHaveBeenCalled();
  });

  it('answers busy when the queue fills while the decks were being read', async () => {
    const combine: CombineDecks = async () => {
      throw new MergeQueueFullError();
    };
    const useCase = new BuildDeckSelectionUseCase(
      service,
      storage(),
      combine,
      () => false
    );

    const outcome = await useCase.execute(
      OWNER,
      ['a.apkg', 'b.apkg'],
      'merged'
    );

    expect(outcome).toEqual({ kind: 'busy' });
    expect(fs.readdirSync(path.join(spoolBase, 'download-spool'))).toEqual([]);
  });

  it('refuses a second build for the same user while the first runs', async () => {
    let release: () => void = () => undefined;
    const combine: CombineDecks = (outPath, _parent, sources) =>
      new Promise((resolve) => {
        release = () => {
          fs.writeFileSync(outPath, 'combined');
          resolve(
            sources.map((_, index) => ({
              index,
              status: 'merged',
              notes: 1,
              duplicates: 0,
            }))
          );
        };
      });
    const useCase = new BuildDeckSelectionUseCase(
      service,
      storage(),
      combine,
      () => false,
      NO_COOLDOWN
    );

    const first = useCase.execute(OWNER, ['a.apkg', 'b.apkg'], 'merged');
    const second = await useCase.execute(OWNER, ['a.apkg'], 'zip');
    await vi.waitFor(() =>
      expect(
        fs.readdirSync(path.join(spoolBase, 'download-spool')).length
      ).toBeGreaterThan(0)
    );
    release();

    expect(second).toEqual({ kind: 'already_building' });
    expect(await first).toMatchObject({ kind: 'ready' });
    expect(await useCase.execute(OWNER, ['a.apkg'], 'zip')).toMatchObject({
      kind: 'ready',
    });
  });

  it('removes the build directory once the file is ready', async () => {
    const useCase = new BuildDeckSelectionUseCase(service, storage());

    const outcome = await useCase.execute(OWNER, ['a.apkg', 'b.apkg'], 'zip');

    expect(outcome).toMatchObject({ kind: 'ready' });
    const entries = fs.readdirSync(path.join(spoolBase, 'download-spool'));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatch(/^selection-7-[0-9a-f-]{36}-2\.zip$/);
  });

  it("keeps only the user's newest built file, and other users' files", async () => {
    const spoolDir = path.join(spoolBase, 'download-spool');
    fs.mkdirSync(spoolDir);
    const othersFile = `selection-70-${randomUUID()}-2.zip`;
    fs.writeFileSync(path.join(spoolDir, othersFile), 'other');
    const useCase = new BuildDeckSelectionUseCase(
      service,
      storage(),
      undefined,
      undefined,
      NO_COOLDOWN
    );

    const first = await useCase.execute(OWNER, ['a.apkg', 'b.apkg'], 'zip');
    const second = await useCase.execute(OWNER, ['a.apkg'], 'zip');

    expect(first).toMatchObject({ kind: 'ready' });
    expect(second).toMatchObject({ kind: 'ready' });
    const secondToken = (second as { token: string }).token;
    expect(fs.readdirSync(spoolDir).sort()).toEqual(
      [othersFile, `selection-7-${secondToken}-1.zip`].sort()
    );
    expect(
      await findSelectionFile(OWNER, (first as { token: string }).token)
    ).toBeNull();
  });

  it('answers busy without reading storage once the spool holds its limit', async () => {
    const spoolDir = path.join(spoolBase, 'download-spool');
    fs.mkdirSync(spoolDir);
    const held = path.join(spoolDir, `selection-70-${randomUUID()}-2.zip`);
    fs.writeFileSync(held, '');
    fs.truncateSync(held, SPOOL_MAX_BYTES);
    const objects = storage();
    const useCase = new BuildDeckSelectionUseCase(service, objects);

    const outcome = await useCase.execute(OWNER, ['a.apkg', 'b.apkg'], 'zip');

    expect(outcome).toEqual({ kind: 'busy' });
    expect(objects.getFileStream).not.toHaveBeenCalled();
    expect(fs.readdirSync(spoolDir)).toEqual([path.basename(held)]);
  });

  it('still builds when an hour-old file is what filled the spool', async () => {
    const spoolDir = path.join(spoolBase, 'download-spool');
    fs.mkdirSync(spoolDir);
    const stale = path.join(spoolDir, `selection-70-${randomUUID()}-2.zip`);
    fs.writeFileSync(stale, '');
    fs.truncateSync(stale, SPOOL_MAX_BYTES);
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(stale, twoHoursAgo, twoHoursAgo);
    const useCase = new BuildDeckSelectionUseCase(service, storage());

    const outcome = await useCase.execute(OWNER, ['a.apkg', 'b.apkg'], 'zip');

    expect(outcome).toMatchObject({ kind: 'ready' });
    expect(fs.existsSync(stale)).toBe(false);
  });

  function fillSpoolTo(bytes: number): string {
    const spoolDir = path.join(spoolBase, 'download-spool');
    fs.mkdirSync(spoolDir, { recursive: true });
    const name = `selection-70-${randomUUID()}-2.zip`;
    const held = path.join(spoolDir, name);
    fs.writeFileSync(held, '');
    fs.truncateSync(held, bytes);
    return name;
  }

  it('builds one selection at a time and answers busy to another user meanwhile', async () => {
    await db('uploads').insert([
      { owner: 8, key: 'c.apkg', filename: 'Chemistry.apkg' },
      { owner: 8, key: 'd.apkg', filename: 'Drugs.apkg' },
    ]);
    const objects = storageWith({
      'a.apkg': 'aaa',
      'b.apkg': 'bbb',
      'c.apkg': 'ccc',
      'd.apkg': 'ddd',
    });
    let finish: () => void = () => undefined;
    const combine: CombineDecks = (outPath, _parent, sources) =>
      new Promise((resolve) => {
        finish = () => {
          fs.writeFileSync(outPath, 'combined');
          resolve(
            sources.map((_, index) => ({
              index,
              status: 'merged',
              notes: 1,
              duplicates: 0,
            }))
          );
        };
      });
    const useCase = new BuildDeckSelectionUseCase(
      service,
      objects,
      combine,
      () => false
    );

    const first = useCase.execute(OWNER, ['a.apkg', 'b.apkg'], 'merged');
    const other = await useCase.execute('8', ['c.apkg', 'd.apkg'], 'zip');
    await vi.waitFor(() =>
      expect(
        fs.readdirSync(path.join(spoolBase, 'download-spool')).length
      ).toBeGreaterThan(0)
    );
    finish();

    expect(other).toEqual({ kind: 'busy' });
    expect(objects.getObjectSize).not.toHaveBeenCalledWith('c.apkg');
    expect(await first).toMatchObject({ kind: 'ready' });
    expect(
      await useCase.execute('8', ['c.apkg', 'd.apkg'], 'zip')
    ).toMatchObject({ kind: 'ready' });
  });

  it('keeps room for every unpacked copy a combined deck needs', async () => {
    const combine = vi.fn<CombineDecks>();
    const useCase = new BuildDeckSelectionUseCase(
      service,
      storage(),
      combine,
      () => false,
      NO_COOLDOWN
    );
    const room = 6 + MERGE_WORKING_COPIES * MERGE_UNPACKED_MAX_BYTES;
    fillSpoolTo(SPOOL_MAX_BYTES - room + 1);

    expect(
      await useCase.execute(OWNER, ['a.apkg', 'b.apkg'], 'merged')
    ).toEqual({ kind: 'busy' });
    expect(combine).not.toHaveBeenCalled();
    expect(
      await useCase.execute(OWNER, ['a.apkg', 'b.apkg'], 'zip')
    ).toMatchObject({ kind: 'ready' });
  });

  it('reserves the unpacked budget the merge script enforces', () => {
    const script = fs.readFileSync(
      path.join(__dirname, '../../../create_deck/merge_decks.py'),
      'utf8'
    );
    const untrusted = fs.readFileSync(
      path.join(__dirname, '../../../create_deck/helpers/untrusted_apkg.py'),
      'utf8'
    );

    expect(script).toContain(
      'MAX_UNPACKED_BYTES = untrusted_apkg.MAX_TOTAL_BYTES // 2'
    );
    expect(untrusted).toContain('MAX_TOTAL_BYTES = 1024 * 1024 * 1024');
    expect(MERGE_UNPACKED_MAX_BYTES).toBe(512 * 1024 * 1024);
  });

  it('counts a download still streaming after its file was removed toward the spool limit', async () => {
    const close = openDownload(
      '70',
      'selection-70-gone-2.zip',
      SPOOL_MAX_BYTES
    );
    const useCase = new BuildDeckSelectionUseCase(service, storage());

    try {
      expect(await useCase.execute(OWNER, ['a.apkg', 'b.apkg'], 'zip')).toEqual(
        { kind: 'busy' }
      );
    } finally {
      close?.();
    }
  });

  it('counts a download whose file is still on disk only once', async () => {
    const half = SPOOL_MAX_BYTES / 2;
    const close = openDownload('70', fillSpoolTo(half), half);
    const useCase = new BuildDeckSelectionUseCase(service, storage());

    try {
      expect(
        await useCase.execute(OWNER, ['a.apkg', 'b.apkg'], 'zip')
      ).toMatchObject({ kind: 'ready' });
    } finally {
      close?.();
    }
  });

  it('refuses a build while the same user still has a download streaming', async () => {
    const close = openDownload(OWNER, 'selection-7-open-1.zip', 3);
    const objects = storage();
    const useCase = new BuildDeckSelectionUseCase(service, objects);

    try {
      expect(await useCase.execute(OWNER, ['a.apkg'], 'zip')).toEqual({
        kind: 'already_building',
      });
      expect(objects.getFileStream).not.toHaveBeenCalled();
    } finally {
      close?.();
    }
  });

  function hungStorage() {
    const signals: AbortSignal[] = [];
    const objects = {
      getObjectSize: vi.fn(async (_key: string, signal: AbortSignal) => {
        signals.push(signal);
        return 3;
      }),
      getFileStream: vi.fn((_key: string, signal: AbortSignal) => {
        signals.push(signal);
        return new Promise(() => undefined);
      }),
    } as unknown as StorageHandler;
    return { objects, signals };
  }

  it('gives up on a build that hangs past its deadline, aborts storage and frees the slot', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await db('uploads').insert([
      { owner: 8, key: 'c.apkg', filename: 'Chemistry.apkg' },
    ]);
    const hung = hungStorage();
    const stuck = new BuildDeckSelectionUseCase(
      service,
      hung.objects,
      undefined,
      undefined,
      { deadlineMs: 50, cooldownMs: 0 }
    );

    expect(await stuck.execute(OWNER, ['a.apkg'], 'zip')).toEqual({
      kind: 'busy',
    });
    expect(hung.signals).toHaveLength(2);
    expect(hung.signals.every((signal) => signal.aborted)).toBe(true);
    expect(
      await new BuildDeckSelectionUseCase(
        service,
        storageWith({ 'c.apkg': 'ccc' })
      ).execute('8', ['c.apkg'], 'zip')
    ).toMatchObject({ kind: 'ready' });
  });

  it('stops a zip the deadline cuts off mid-write without an unhandled rejection, and removes its build directory', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const createWriteStream = fs.createWriteStream;
    vi.spyOn(fs, 'createWriteStream').mockImplementation(((
      ...args: Parameters<typeof fs.createWriteStream>
    ) => {
      const stream = createWriteStream(...args);
      if (String(args[0]).endsWith('out.zip')) {
        stream.once('open', () => vi.advanceTimersByTime(1000));
      }
      return stream;
    }) as typeof fs.createWriteStream);
    const useCase = new BuildDeckSelectionUseCase(
      service,
      storage(),
      undefined,
      undefined,
      { deadlineMs: 1000, cooldownMs: 0 }
    );

    try {
      expect(await useCase.execute(OWNER, ['a.apkg', 'b.apkg'], 'zip')).toEqual(
        { kind: 'busy' }
      );
      await vi.waitFor(() =>
        expect(fs.readdirSync(path.join(spoolBase, 'download-spool'))).toEqual(
          []
        )
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
      vi.useRealTimers();
    }
  });

  it('aborts a combine that hangs past the deadline', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let combineSignal: AbortSignal | undefined;
    const combine: CombineDecks = (_outPath, _parent, _sources, signal) => {
      combineSignal = signal;
      return new Promise(() => undefined);
    };
    const useCase = new BuildDeckSelectionUseCase(
      service,
      storage(),
      combine,
      () => false,
      { deadlineMs: 50, cooldownMs: 0 }
    );

    expect(
      await useCase.execute(OWNER, ['a.apkg', 'b.apkg'], 'merged')
    ).toEqual({ kind: 'busy' });
    expect(combineSignal?.aborted).toBe(true);
  });

  function earlierSelection(): string {
    const spoolDir = path.join(spoolBase, 'download-spool');
    fs.mkdirSync(spoolDir, { recursive: true });
    const name = `selection-7-${randomUUID()}-2.zip`;
    fs.writeFileSync(path.join(spoolDir, name), 'earlier');
    return name;
  }

  it('leaves no new selection file and keeps the earlier one when the deadline fires after the combiner wrote its output', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const earlier = earlierSelection();
    const combine: CombineDecks = (outPath, _parent, sources, signal) => {
      fs.writeFileSync(outPath, 'combined');
      return new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          resolve(
            sources.map((_, index) => ({
              index,
              status: 'merged',
              notes: 1,
              duplicates: 0,
            }))
          );
        });
      });
    };
    const useCase = new BuildDeckSelectionUseCase(
      service,
      storage(),
      combine,
      () => false,
      { deadlineMs: 50, cooldownMs: 0 }
    );

    expect(
      await useCase.execute(OWNER, ['a.apkg', 'b.apkg'], 'merged')
    ).toEqual({ kind: 'busy' });
    await vi.waitFor(() =>
      expect(fs.readdirSync(path.join(spoolBase, 'download-spool'))).toEqual([
        earlier,
      ])
    );
  });

  it('hands out the token for a file the deadline caught while it was being moved into place', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const earlier = earlierSelection();
    const rename = fs.promises.rename;
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      vi.advanceTimersByTime(1000);
      return rename(from, to);
    });
    const useCase = new BuildDeckSelectionUseCase(
      service,
      storage(),
      undefined,
      undefined,
      { deadlineMs: 1000, cooldownMs: 0 }
    );

    try {
      const outcome = await useCase.execute(OWNER, ['a.apkg', 'b.apkg'], 'zip');

      expect(outcome).toMatchObject({ kind: 'ready' });
      const token = (outcome as { token: string }).token;
      expect(fs.readdirSync(path.join(spoolBase, 'download-spool'))).toEqual([
        `selection-7-${token}-2.zip`,
      ]);
      expect(earlier).not.toContain(token);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps an earlier selection a download started streaming while the next one was building', async () => {
    const earlier = earlierSelection();
    let release: () => void = () => undefined;
    const combine: CombineDecks = (outPath, _parent, sources) =>
      new Promise((resolve) => {
        release = () => {
          fs.writeFileSync(outPath, 'combined');
          resolve(
            sources.map((_, index) => ({
              index,
              status: 'merged',
              notes: 1,
              duplicates: 0,
            }))
          );
        };
      });
    const useCase = new BuildDeckSelectionUseCase(
      service,
      storage(),
      combine,
      () => false,
      NO_COOLDOWN
    );

    const building = useCase.execute(OWNER, ['a.apkg', 'b.apkg'], 'merged');
    await vi.waitFor(() =>
      expect(
        fs
          .readdirSync(path.join(spoolBase, 'download-spool'))
          .some((name) => name.startsWith('build-'))
      ).toBe(true)
    );
    const close = openDownload(OWNER, earlier, 'earlier'.length);
    try {
      release();
      const outcome = await building;

      expect(outcome).toMatchObject({ kind: 'ready' });
      const token = (outcome as { token: string }).token;
      expect(
        fs.readdirSync(path.join(spoolBase, 'download-spool')).sort()
      ).toEqual([earlier, `selection-7-${token}-2.apkg`].sort());
    } finally {
      close?.();
    }
  });

  it('keeps a user off the slot for a short while after a build, and no one else', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    await db('uploads').insert([
      { owner: 8, key: 'c.apkg', filename: 'Chemistry.apkg' },
    ]);
    const objects = storageWith({ 'a.apkg': 'aaa', 'c.apkg': 'ccc' });
    const useCase = new BuildDeckSelectionUseCase(
      service,
      objects,
      undefined,
      undefined,
      { cooldownMs: 1000 }
    );

    try {
      expect(await useCase.execute(OWNER, ['a.apkg'], 'zip')).toMatchObject({
        kind: 'ready',
      });
      expect(await useCase.execute(OWNER, ['a.apkg'], 'zip')).toEqual({
        kind: 'busy',
      });
      expect(await useCase.execute('8', ['c.apkg'], 'zip')).toMatchObject({
        kind: 'ready',
      });
      vi.setSystemTime(Date.now() + 1000);
      expect(await useCase.execute(OWNER, ['a.apkg'], 'zip')).toMatchObject({
        kind: 'ready',
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
