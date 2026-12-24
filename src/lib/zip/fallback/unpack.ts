import { spawn } from 'node:child_process';
import {
  createWriteStream,
  promises as fsPromises,
  type WriteStream,
} from 'node:fs';
import { join } from 'node:path';

import { markTimedOut } from '../../subprocess/killOnTimeout';
import { logToolDuration } from '../../subprocess/logToolDuration';
import {
  MAX_ARCHIVE_ENTRIES,
  MAX_EXTRACTED_BYTES,
  MAX_RECOVERY_MS,
} from '../zipLimits';
import { excludeExtractionArtifacts } from './excludeExtractionArtifacts';
import { listFiles } from './listFiles';
import { File, RecoveredArchive } from './types';
import { ZipRecoveryTooLargeError } from './ZipRecoveryTooLargeError';

export interface UnpackLimits {
  tarPath: string;
  maxBytes: number;
  maxEntries: number;
  timeoutMs: number;
  checkIntervalMs: number;
  killGraceMs: number;
}

const DEFAULT_LIMITS: UnpackLimits = {
  tarPath: '/usr/bin/bsdtar',
  maxBytes: MAX_EXTRACTED_BYTES,
  maxEntries: MAX_ARCHIVE_ENTRIES,
  timeoutMs: MAX_RECOVERY_MS,
  checkIntervalMs: 250,
  killGraceMs: 5000,
};

interface ExtractedTotals {
  bytes: number;
  entries: number;
}

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ENOENT';
}

async function addExtracted(
  directory: string,
  ownFiles: ReadonlySet<string>,
  totals: ExtractedTotals,
  maxEntries: number
): Promise<void> {
  const entries = await fsPromises.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (totals.entries > maxEntries) return;
    const entryPath = join(directory, entry.name);
    if (ownFiles.has(entryPath)) continue;
    totals.entries += 1;
    if (entry.isDirectory()) {
      await addExtracted(entryPath, ownFiles, totals, maxEntries);
    } else {
      totals.bytes += (await fsPromises.lstat(entryPath)).size;
    }
  }
}

// Every entry of any type counts, and a walk that cannot finish rejects, so
// what it could not see is never treated as nothing.
async function extractedTotals(
  workspace: string,
  ownFiles: ReadonlySet<string>,
  maxEntries: number
): Promise<ExtractedTotals> {
  const totals = { bytes: 0, entries: 0 };
  try {
    await addExtracted(workspace, ownFiles, totals, maxEntries);
  } catch (error: unknown) {
    if (!isMissing(error) || (await workspaceExists(workspace))) throw error;
  }
  return totals;
}

// An archive can write a directory without read or search permission; rm
// cannot descend into it until that is restored.
async function restoreDirectoryAccess(directory: string): Promise<void> {
  await fsPromises.chmod(directory, 0o700).catch(() => undefined);
  const entries = await fsPromises
    .readdir(directory, { withFileTypes: true })
    .catch(() => []);
  for (const entry of entries) {
    if (entry.isDirectory()) {
      await restoreDirectoryAccess(join(directory, entry.name));
    }
  }
}

function workspaceExists(workspace: string): Promise<boolean> {
  return fsPromises.stat(workspace).then(
    () => true,
    () => false
  );
}

async function removeWorkspace(workspace: string): Promise<void> {
  try {
    await restoreDirectoryAccess(workspace);
    await fsPromises.rm(workspace, { recursive: true, force: true });
  } catch {
    console.warn('[zip] could not remove a refused recovery workspace');
  }
}

function openLog(logPath: string) {
  return createWriteStream(logPath, { flags: 'a' }).on('error', () => {
    console.warn('[zip] recovery log is unavailable');
  });
}

// A log still opening when unpack settles creates its file afterwards, inside
// a workspace the caller may already be removing (ENOTEMPTY).
function closeLog(stream: WriteStream): Promise<void> {
  if (stream.closed) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    stream.once('close', () => resolve());
    stream.destroy();
  });
}

export function unpack(
  filePath: string,
  workspace: string,
  overrides: Partial<UnpackLimits> = {}
): Promise<RecoveredArchive> {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  return new Promise((resolve, reject) => {
    const stdoutLogPath = join(workspace, 'tar_stdout.log');
    const stderrLogPath = join(workspace, 'tar_stderr.log');
    const ownFiles = new Set([filePath, stdoutLogPath, stderrLogPath]);

    const stdoutStream = openLog(stdoutLogPath);
    const stderrStream = openLog(stderrLogPath);

    const decompressProcess = spawn(limits.tarPath, ['xvf', filePath], {
      cwd: workspace,
    });
    logToolDuration(decompressProcess, 'tar');

    decompressProcess.stdout.pipe(stdoutStream);
    decompressProcess.stderr.pipe(stderrStream);

    let settled = false;
    let checking = false;

    const rejectAndClean = () => {
      void Promise.all([closeLog(stdoutStream), closeLog(stderrStream)])
        .then(() => removeWorkspace(workspace))
        .then(() => reject(new ZipRecoveryTooLargeError()));
    };

    const isOverLimit = (totals: ExtractedTotals) =>
      totals.bytes > limits.maxBytes || totals.entries > limits.maxEntries;

    const abort = (reason: 'size' | 'deadline') => {
      if (settled) return;
      settled = true;
      // Only the deadline counts as a timeout in the duration log, and only
      // while the tool is still running; a size abort, or a tool that already
      // exited and is only waiting for its pipes, stays what it was. The kill
      // below is unchanged.
      if (
        reason === 'deadline' &&
        decompressProcess.exitCode === null &&
        decompressProcess.signalCode === null
      ) {
        markTimedOut(decompressProcess);
      }
      clearInterval(sizeCheck);
      clearTimeout(deadline);
      // A killed tool normally closes at once. The grace period covers one
      // whose output pipes are held open, so the upload cannot hang on it.
      const grace = setTimeout(rejectAndClean, limits.killGraceMs);
      decompressProcess.once('close', () => {
        clearTimeout(grace);
        rejectAndClean();
      });
      decompressProcess.kill('SIGKILL');
    };

    // An early stop only: while the tool runs, an entry can vanish between
    // readdir and lstat, so a walk error here waits for the check after close.
    const abortIfTooLarge = async () => {
      try {
        const totals = await extractedTotals(
          workspace,
          ownFiles,
          limits.maxEntries
        );
        if (isOverLimit(totals)) abort('size');
      } catch {
        return;
      } finally {
        checking = false;
      }
    };

    const settleExtraction = async () => {
      let totals: ExtractedTotals;
      let files: File[];
      try {
        totals = await extractedTotals(workspace, ownFiles, limits.maxEntries);
        if (isOverLimit(totals)) {
          rejectAndClean();
          return;
        }
        files = await listFiles(workspace);
      } catch (error: unknown) {
        if (isMissing(error) && !(await workspaceExists(workspace))) {
          reject(error);
          return;
        }
        rejectAndClean();
        return;
      }
      resolve({
        files: excludeExtractionArtifacts(files, [...ownFiles]),
        entries: totals.entries,
      });
    };
    const sizeCheck = setInterval(() => {
      if (checking) return;
      checking = true;
      void abortIfTooLarge();
    }, limits.checkIntervalMs);

    const deadline = setTimeout(() => abort('deadline'), limits.timeoutMs);

    decompressProcess.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearInterval(sizeCheck);
      clearTimeout(deadline);
      void Promise.all([closeLog(stdoutStream), closeLog(stderrStream)]).then(
        () => reject(error)
      );
    });

    decompressProcess.on('close', () => {
      if (settled) return;
      settled = true;
      clearInterval(sizeCheck);
      clearTimeout(deadline);
      // We are not reading the status code because we support partial extraction
      void settleExtraction();
    });
  });
}
