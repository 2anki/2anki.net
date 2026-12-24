import { type Dirent, promises as fsPromises } from 'node:fs';
import { join } from 'node:path';

export interface ExtractedTotals {
  bytes: number;
  entries: number;
  directories: number;
}

export interface ExtractedWalk {
  totals: ExtractedTotals;
  failed: boolean;
}

interface WalkLimits {
  maxBytes: number;
  maxEntries: number;
  maxTotalEntries: number;
}

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ENOENT';
}

export function isOverLimits(
  totals: ExtractedTotals,
  limits: WalkLimits
): boolean {
  return (
    totals.bytes > limits.maxBytes ||
    totals.entries > limits.maxEntries ||
    totals.entries + totals.directories > limits.maxTotalEntries
  );
}

export async function walkExtracted(
  root: string,
  limits: WalkLimits
): Promise<ExtractedWalk> {
  const totals: ExtractedTotals = { bytes: 0, entries: 0, directories: 0 };
  let failed = false;

  async function readEntries(directory: string): Promise<Dirent[]> {
    try {
      return await fsPromises.readdir(directory, { withFileTypes: true });
    } catch (error: unknown) {
      if (directory === root || !isMissing(error)) failed = true;
      return [];
    }
  }

  async function addSize(entryPath: string): Promise<void> {
    try {
      totals.bytes += (await fsPromises.lstat(entryPath)).size;
    } catch (error: unknown) {
      if (!isMissing(error)) failed = true;
    }
  }

  async function visit(directory: string): Promise<void> {
    for (const entry of await readEntries(directory)) {
      if (isOverLimits(totals, limits)) return;
      const entryPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        totals.directories += 1;
        await visit(entryPath);
      } else {
        totals.entries += 1;
        await addSize(entryPath);
      }
    }
  }

  await visit(root);
  return { totals, failed };
}
