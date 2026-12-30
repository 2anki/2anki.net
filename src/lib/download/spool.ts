import fs from 'node:fs';
import path from 'node:path';

import { openDownloads } from './spoolLedger';

const SPOOL_DIR_NAME = 'download-spool';
const STALE_SPOOL_MS = 60 * 60 * 1000;

export function spoolDirectory(): string {
  return path.join(process.env.WORKSPACE_BASE!, SPOOL_DIR_NAME);
}

async function entryBytes(entryPath: string): Promise<number> {
  const stats = await fs.promises.stat(entryPath);
  if (!stats.isDirectory()) {
    return stats.size;
  }
  const names = await fs.promises.readdir(entryPath);
  const sizes = await Promise.all(
    names.map(async (name) => {
      const inner = await fs.promises.stat(path.join(entryPath, name));
      return inner.isFile() ? inner.size : 0;
    })
  );
  return sizes.reduce((sum, size) => sum + size, 0);
}

export async function spoolBytes(
  spoolDir: string,
  countedElsewhere: ReadonlySet<string> = new Set()
): Promise<number> {
  let names: string[];
  try {
    names = await fs.promises.readdir(spoolDir);
  } catch {
    return 0;
  }
  const sizes = await Promise.all(
    names
      .filter((name) => !countedElsewhere.has(name))
      .map((name) => entryBytes(path.join(spoolDir, name)).catch(() => 0))
  );
  return sizes.reduce((sum, size) => sum + size, 0);
}

// A spool entry outlives its download only when the process died mid-serve or
// mid-build. Pruning by age on the next download keeps the dir self-contained;
// a file still being served survives its own unlink through the open
// descriptor.
export async function pruneStaleSpoolFiles(spoolDir: string): Promise<void> {
  try {
    const cutoff = Date.now() - STALE_SPOOL_MS;
    const names = await fs.promises.readdir(spoolDir);
    const serving = openDownloads().names;
    await Promise.all(
      names
        .filter((name) => !serving.has(name))
        .map(async (name) => {
          const entryPath = path.join(spoolDir, name);
          const { mtimeMs } = await fs.promises.stat(entryPath);
          if (mtimeMs < cutoff) {
            await fs.promises.rm(entryPath, { recursive: true, force: true });
          }
        })
    );
  } catch {
    // Pruning is opportunistic; the download itself never waits on it.
  }
}
