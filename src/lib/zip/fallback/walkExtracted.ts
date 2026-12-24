import { type Dirent, promises as fsPromises } from 'node:fs';
import { join } from 'node:path';

export interface ExtractedTotals {
  bytes: number;
  entries: number;
}

export interface ExtractedWalk {
  totals: ExtractedTotals;
  failed: boolean;
}

interface WalkLimits {
  maxBytes: number;
  maxEntries: number;
}

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ENOENT';
}

export async function walkExtracted(
  root: string,
  limits: WalkLimits
): Promise<ExtractedWalk> {
  const totals: ExtractedTotals = { bytes: 0, entries: 0 };
  let failed = false;
  const isOver = () =>
    totals.bytes > limits.maxBytes || totals.entries > limits.maxEntries;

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
      if (isOver()) return;
      totals.entries += 1;
      const entryPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(entryPath);
      } else {
        await addSize(entryPath);
      }
    }
  }

  await visit(root);
  return { totals, failed };
}
