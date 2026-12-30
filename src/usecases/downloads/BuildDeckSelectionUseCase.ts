import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';

import type StorageHandler from '../../lib/storage/StorageHandler';
import type DownloadService from '../../services/DownloadService';
import type { OwnedFile } from '../../data_layer/DownloadRepository';
import { createZipArchive } from '../../lib/archiver/createZipArchive';
import { formatDeckName } from '../../lib/formatDeckName';
import { toDownloadBasename } from '../../lib/getSafeFilename';
import {
  isMergeQueueFull,
  mergeDecks,
  MergeQueueFullError,
  type MergeResult,
  type MergeSource,
} from '../../lib/anki/mergeDecks';
import {
  pruneStaleSpoolFiles,
  spoolBytes,
  spoolDirectory,
} from '../../lib/download/spool';
import { hasOpenDownload, openDownloads } from '../../lib/download/spoolLedger';
import {
  removeOtherSelectionFiles,
  selectionDownloadName,
  selectionFilePath,
  type DeckSelectionFormat,
} from '../../lib/download/deckSelectionFiles';

export const MAX_SELECTED_DECKS = 20;
export const ZIP_MAX_BYTES = 500 * 1024 * 1024;
export const MERGED_MAX_BYTES = 250 * 1024 * 1024;
export const MERGED_PARENT_DECK = '2anki';
export const SPOOL_MAX_BYTES = 4 * 1024 * 1024 * 1024;
export const MERGE_UNPACKED_MAX_BYTES = 512 * 1024 * 1024;
export const MERGE_WORKING_COPIES = 6;
export const BUILD_DEADLINE_MS = 3 * 60_000;
export const BUILD_COOLDOWN_MS = 5_000;

export interface BuildTiming {
  deadlineMs: number;
  cooldownMs: number;
}

export type MissingReason = 'missing' | 'unreadable';

export interface SelectionDeck {
  key: string;
  name: string;
}

export interface MissingDeck extends SelectionDeck {
  reason: MissingReason;
}

export type DeckSelectionOutcome =
  | { kind: 'not_found' }
  | { kind: 'already_building' }
  | { kind: 'busy' }
  | { kind: 'too_large'; limitBytes: number; bytes: number }
  | { kind: 'nothing_to_download'; missing: MissingDeck[] }
  | {
      kind: 'ready';
      token: string;
      filename: string;
      included: SelectionDeck[];
      missing: MissingDeck[];
      bytes: number;
    };

export type CombineDecks = (
  outPath: string,
  parent: string,
  sources: MergeSource[],
  signal: AbortSignal
) => Promise<MergeResult[]>;

interface SpooledDeck extends SelectionDeck {
  path: string;
}

let buildingOwner: string | null = null;
const cooledUntil = new Map<string, number>();

function coolingDown(owner: string): boolean {
  const now = Date.now();
  for (const [key, until] of cooledUntil) {
    if (until <= now) cooledUntil.delete(key);
  }
  return cooledUntil.has(owner);
}

export function forgetDeckSelectionCooldownsForTesting(): void {
  cooledUntil.clear();
}

interface BuildProgress {
  committing: boolean;
}

function busyOnceAborted(
  owner: string,
  signal: AbortSignal,
  progress: BuildProgress
): Promise<DeckSelectionOutcome> {
  return new Promise((resolve) => {
    signal.addEventListener(
      'abort',
      () => {
        if (progress.committing) return;
        console.warn('Deck selection build ran out of time', { owner });
        resolve({ kind: 'busy' });
      },
      { once: true }
    );
  });
}

async function heldSpoolBytes(spoolDir: string): Promise<number> {
  const open = openDownloads();
  return (await spoolBytes(spoolDir, open.names)) + open.bytes;
}

function displayName(file: OwnedFile): string {
  return formatDeckName(file.filename ?? file.key);
}

function spoolReservation(
  format: DeckSelectionFormat,
  sourceBytes: number
): number {
  if (format === 'zip') {
    return 2 * sourceBytes;
  }
  return sourceBytes + MERGE_WORKING_COPIES * MERGE_UNPACKED_MAX_BYTES;
}

function uniqueEntryNames(decks: SelectionDeck[]): string[] {
  const taken = new Set<string>();
  return decks.map((deck) => {
    const base = toDownloadBasename(deck.name);
    let candidate = `${base}.apkg`;
    let number = 2;
    while (taken.has(candidate)) {
      candidate = `${base} (${number}).apkg`;
      number += 1;
    }
    taken.add(candidate);
    return candidate;
  });
}

async function writeZip(
  decks: SpooledDeck[],
  outPath: string,
  signal: AbortSignal
): Promise<void> {
  const archive = createZipArchive({ store: true });
  const output = fs.createWriteStream(outPath, { flags: 'wx' });
  const stopArchive = () => archive.abort();
  signal.addEventListener('abort', stopArchive, { once: true });
  try {
    const written = pipeline(archive, output, { signal });
    uniqueEntryNames(decks).forEach((entryName, index) => {
      archive.file(decks[index].path, { name: entryName });
    });
    await Promise.all([written, archive.finalize()]);
  } finally {
    signal.removeEventListener('abort', stopArchive);
  }
}

export class BuildDeckSelectionUseCase {
  private readonly timing: BuildTiming;

  constructor(
    private readonly service: DownloadService,
    private readonly storage: StorageHandler,
    private readonly combine: CombineDecks = mergeDecks,
    private readonly mergeQueueFull: () => boolean = isMergeQueueFull,
    timing: Partial<BuildTiming> = {}
  ) {
    this.timing = {
      deadlineMs: BUILD_DEADLINE_MS,
      cooldownMs: BUILD_COOLDOWN_MS,
      ...timing,
    };
  }

  async execute(
    owner: string,
    keys: string[],
    format: DeckSelectionFormat
  ): Promise<DeckSelectionOutcome> {
    const owned = await this.service.findOwnedFiles(owner, keys);
    const byKey = new Map(owned.map((file) => [file.key, file]));
    const ordered = keys.map((key) => byKey.get(key));
    if (ordered.some((file) => file == null)) {
      return { kind: 'not_found' };
    }
    if (buildingOwner === owner || hasOpenDownload(owner)) {
      return { kind: 'already_building' };
    }
    if (buildingOwner != null || coolingDown(owner)) {
      return { kind: 'busy' };
    }
    if (format === 'merged' && this.mergeQueueFull()) {
      return { kind: 'busy' };
    }
    buildingOwner = owner;
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), this.timing.deadlineMs);
    const progress: BuildProgress = { committing: false };
    try {
      return await Promise.race([
        this.build(
          owner,
          ordered as OwnedFile[],
          format,
          deadline.signal,
          progress
        ),
        busyOnceAborted(owner, deadline.signal, progress),
      ]);
    } catch (error) {
      if (progress.committing || !deadline.signal.aborted) throw error;
      return { kind: 'busy' };
    } finally {
      clearTimeout(timer);
      buildingOwner = null;
      cooledUntil.set(owner, Date.now() + this.timing.cooldownMs);
    }
  }

  private async build(
    owner: string,
    files: OwnedFile[],
    format: DeckSelectionFormat,
    signal: AbortSignal,
    progress: BuildProgress
  ): Promise<DeckSelectionOutcome> {
    const missing: MissingDeck[] = [];
    const available: Array<{ file: OwnedFile; size: number }> = [];
    for (const file of files) {
      const size = await this.storedSize(file.key, signal);
      if (size == null) {
        missing.push({
          key: file.key,
          name: displayName(file),
          reason: 'missing',
        });
      } else {
        available.push({ file, size });
      }
    }
    const limitBytes = format === 'zip' ? ZIP_MAX_BYTES : MERGED_MAX_BYTES;
    const totalBytes = available.reduce((sum, deck) => sum + deck.size, 0);
    if (totalBytes > limitBytes) {
      return { kind: 'too_large', limitBytes, bytes: totalBytes };
    }

    const spoolDir = spoolDirectory();
    await fs.promises.mkdir(spoolDir, { recursive: true });
    await pruneStaleSpoolFiles(spoolDir);
    const held = await heldSpoolBytes(spoolDir);
    if (held + spoolReservation(format, totalBytes) > SPOOL_MAX_BYTES) {
      console.warn('Deck selection refused, spool full', { owner });
      return { kind: 'busy' };
    }
    const buildDir = path.join(spoolDir, `build-${randomUUID()}`);
    try {
      await fs.promises.mkdir(buildDir);
      const spooled: SpooledDeck[] = [];
      for (const [index, { file }] of available.entries()) {
        const deckPath = path.join(buildDir, `${index}.apkg`);
        const name = displayName(file);
        if (await this.spool(file.key, deckPath, signal)) {
          spooled.push({ key: file.key, name, path: deckPath });
        } else {
          missing.push({ key: file.key, name, reason: 'missing' });
        }
      }
      const needed = format === 'zip' ? 1 : 2;
      if (spooled.length < needed) {
        return { kind: 'nothing_to_download', missing };
      }
      const builtPath = path.join(
        buildDir,
        `out.${format === 'zip' ? 'zip' : 'apkg'}`
      );
      const included =
        format === 'zip'
          ? await this.zip(spooled, builtPath, signal)
          : await this.mergeInto(spooled, builtPath, missing, signal);
      if (included == null) {
        return { kind: 'busy' };
      }
      if (included.length < needed) {
        return { kind: 'nothing_to_download', missing };
      }
      const token = randomUUID();
      const finalPath = selectionFilePath(
        owner,
        token,
        format,
        included.length
      );
      signal.throwIfAborted();
      progress.committing = true;
      await fs.promises.rename(builtPath, finalPath);
      await removeOtherSelectionFiles(owner, finalPath).catch((error) => {
        console.warn('Earlier deck selections not removed', { owner, error });
      });
      const { size } = await fs.promises.stat(finalPath);
      console.info('Deck selection built', {
        owner,
        format,
        deckCount: included.length,
        missingCount: missing.length,
        bytes: size,
      });
      return {
        kind: 'ready',
        token,
        filename: selectionDownloadName(format, included.length),
        included,
        missing,
        bytes: size,
      };
    } finally {
      await fs.promises.rm(buildDir, { recursive: true, force: true });
    }
  }

  private async zip(
    spooled: SpooledDeck[],
    outPath: string,
    signal: AbortSignal
  ): Promise<SelectionDeck[]> {
    await writeZip(spooled, outPath, signal);
    return spooled.map(({ key, name }) => ({ key, name }));
  }

  private async mergeInto(
    spooled: SpooledDeck[],
    outPath: string,
    missing: MissingDeck[],
    signal: AbortSignal
  ): Promise<SelectionDeck[] | null> {
    let results: MergeResult[];
    try {
      results = await this.combine(
        outPath,
        MERGED_PARENT_DECK,
        spooled.map((deck) => ({ path: deck.path, name: deck.name })),
        signal
      );
    } catch (error) {
      if (error instanceof MergeQueueFullError) {
        return null;
      }
      throw error;
    }
    const included: SelectionDeck[] = [];
    results.forEach((result, index) => {
      const { key, name } = spooled[index];
      if (result.status === 'merged') {
        included.push({ key, name });
      } else {
        missing.push({ key, name, reason: 'unreadable' });
      }
    });
    return included;
  }

  private async storedSize(
    key: string,
    signal: AbortSignal
  ): Promise<number | null> {
    try {
      const size = await this.storage.getObjectSize(key, signal);
      return typeof size === 'number' && Number.isFinite(size) ? size : null;
    } catch (error) {
      if (this.service.isMissingStoredDeckError(error)) {
        return null;
      }
      throw error;
    }
  }

  private async spool(
    key: string,
    deckPath: string,
    signal: AbortSignal
  ): Promise<boolean> {
    try {
      const stored = await this.storage.getFileStream(key, signal);
      if (stored == null) {
        return false;
      }
      await pipeline(
        stored.body,
        fs.createWriteStream(deckPath, { flags: 'wx' }),
        { signal }
      );
      return true;
    } catch (error) {
      if (this.service.isMissingStoredDeckError(error)) {
        return false;
      }
      throw error;
    }
  }
}
