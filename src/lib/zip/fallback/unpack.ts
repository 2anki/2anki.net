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
import { File } from './types';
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

async function addExtracted(
  directory: string,
  ownFiles: ReadonlySet<string>,
  totals: ExtractedTotals,
  maxEntries: number
): Promise<void> {
  const entries = await fsPromises
    .readdir(directory, { withFileTypes: true })
    .catch(() => []);
  for (const entry of entries) {
    if (totals.entries > maxEntries) return;
    const entryPath = join(directory, entry.name);
    if (ownFiles.has(entryPath)) continue;
    if (entry.isDirectory()) {
      totals.entries += 1;
      await addExtracted(entryPath, ownFiles, totals, maxEntries);
    } else if (entry.isFile()) {
      totals.entries += 1;
      // bsdtar can replace an entry between readdir and lstat.
      const stats = await fsPromises.lstat(entryPath).catch(() => null);
      totals.bytes += stats?.size ?? 0;
    }
  }
}

async function extractedTotals(
  directory: string,
  ownFiles: ReadonlySet<string>,
  maxEntries: number
): Promise<ExtractedTotals> {
  const totals = { bytes: 0, entries: 0 };
  await addExtracted(directory, ownFiles, totals, maxEntries);
  return totals;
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
): Promise<File[]> {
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
      const fail = () => reject(new ZipRecoveryTooLargeError());
      fsPromises
        .rm(workspace, { recursive: true, force: true })
        .then(fail, fail);
    };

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

    const abortIfTooLarge = async () => {
      try {
        const totals = await extractedTotals(
          workspace,
          ownFiles,
          limits.maxEntries
        );
        if (
          totals.bytes > limits.maxBytes ||
          totals.entries > limits.maxEntries
        )
          abort('size');
      } finally {
        checking = false;
      }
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
      listFiles(workspace)
        .then((files) => {
          const extracted = excludeExtractionArtifacts(files, [...ownFiles]);
          const total = extracted.reduce((sum, f) => sum + (f.size ?? 0), 0);
          if (total > limits.maxBytes || extracted.length > limits.maxEntries) {
            rejectAndClean();
            return;
          }
          resolve(extracted);
        })
        .catch(reject);
    });
  });
}
