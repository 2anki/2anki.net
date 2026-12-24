import { execFile, spawn } from 'node:child_process';
import {
  createWriteStream,
  promises as fsPromises,
  type WriteStream,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { markTimedOut } from '../../subprocess/killOnTimeout';
import { logToolDuration } from '../../subprocess/logToolDuration';
import {
  MAX_ARCHIVE_ENTRIES,
  MAX_EXTRACTED_BYTES,
  MAX_RECOVERY_MS,
} from '../zipLimits';
import { listFiles } from './listFiles';
import { File, RecoveredArchive } from './types';
import { ExtractedWalk, isOverLimits, walkExtracted } from './walkExtracted';
import { ZipRecoveryTooLargeError } from './ZipRecoveryTooLargeError';

export interface UnpackLimits {
  tarPath: string;
  maxBytes: number;
  maxEntries: number;
  maxTotalEntries: number;
  timeoutMs: number;
  checkIntervalMs: number;
  killGraceMs: number;
}

const DEFAULT_LIMITS: UnpackLimits = {
  tarPath: '/usr/bin/bsdtar',
  maxBytes: MAX_EXTRACTED_BYTES,
  maxEntries: MAX_ARCHIVE_ENTRIES,
  maxTotalEntries: 2 * MAX_ARCHIVE_ENTRIES,
  timeoutMs: MAX_RECOVERY_MS,
  checkIntervalMs: 250,
  killGraceMs: 5000,
};

const EXTRACTION_DIRECTORY = 'extracted';

function runInParent(command: string, args: string[], target: string) {
  return new Promise<void>((resolve, reject) => {
    execFile(
      command,
      [...args, '--', basename(target)],
      { cwd: dirname(target), shell: false },
      (error) => (error ? reject(error) : resolve())
    );
  });
}

async function removeWorkspace(workspace: string): Promise<void> {
  try {
    await runInParent('chmod', ['-R', 'u+rwx'], workspace).catch(
      () => undefined
    );
    await runInParent('rm', ['-rf'], workspace);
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

export async function unpack(
  filePath: string,
  workspace: string,
  overrides: Partial<UnpackLimits> = {}
): Promise<RecoveredArchive> {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  const outputDirectory = join(workspace, EXTRACTION_DIRECTORY);
  await fsPromises.mkdir(outputDirectory, { mode: 0o700 });
  return new Promise((resolve, reject) => {
    const stdoutStream = openLog(join(workspace, 'tar_stdout.log'));
    const stderrStream = openLog(join(workspace, 'tar_stderr.log'));

    const decompressProcess = spawn(limits.tarPath, ['xvf', filePath], {
      cwd: outputDirectory,
    });
    logToolDuration(decompressProcess, 'tar');

    decompressProcess.stdout.pipe(stdoutStream);
    decompressProcess.stderr.pipe(stderrStream);

    let settled = false;
    let checking = false;

    const rejectAndClean = (
      error: unknown = new ZipRecoveryTooLargeError()
    ) => {
      void Promise.all([closeLog(stdoutStream), closeLog(stderrStream)])
        .then(() => removeWorkspace(workspace))
        .then(() => reject(error));
    };

    const isRefused = ({ totals, failed }: ExtractedWalk) =>
      failed || isOverLimits(totals, limits);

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
      const grace = setTimeout(() => rejectAndClean(), limits.killGraceMs);
      decompressProcess.once('close', () => {
        clearTimeout(grace);
        rejectAndClean();
      });
      decompressProcess.kill('SIGKILL');
    };

    const abortIfTooLarge = async () => {
      try {
        if (isRefused(await walkExtracted(outputDirectory, limits))) {
          abort('size');
        }
      } finally {
        checking = false;
      }
    };

    const settleExtraction = async () => {
      const walk = await walkExtracted(outputDirectory, limits);
      if (isRefused(walk)) {
        rejectAndClean();
        return;
      }
      let files: File[];
      try {
        files = await listFiles(outputDirectory);
      } catch (error: unknown) {
        rejectAndClean(error);
        return;
      }
      resolve({
        files,
        entries: walk.totals.entries,
        directories: walk.totals.directories,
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
