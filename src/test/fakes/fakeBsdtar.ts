import { EventEmitter } from 'node:events';
import { promises as fsPromises } from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess, spawn as realSpawn } from 'node:child_process';
import { inflateSync, strFromU8 } from 'fflate';

const LOCAL_FILE_HEADER = 0x04034b50;
const LOCAL_FILE_HEADER_LENGTH = 30;
const HAS_DATA_DESCRIPTOR = 0x08;
const STORED = 0;
const DEFLATED = 8;

export const fakeBsdtar = {
  archives: [] as string[],
};

export function resetFakeBsdtar(): void {
  fakeBsdtar.archives = [];
}

interface RecoveredEntry {
  name: string;
  data: Uint8Array;
}

function entryData(method: number, stored: Uint8Array): Uint8Array | null {
  if (method === STORED) return stored;
  if (method === DEFLATED) return inflateSync(stored);
  return null;
}

function readLocalEntries(archive: Uint8Array): RecoveredEntry[] {
  const view = new DataView(
    archive.buffer,
    archive.byteOffset,
    archive.byteLength
  );
  const entries: RecoveredEntry[] = [];
  let offset = 0;
  while (
    offset + LOCAL_FILE_HEADER_LENGTH <= archive.length &&
    view.getUint32(offset, true) === LOCAL_FILE_HEADER
  ) {
    const flags = view.getUint16(offset + 6, true);
    const method = view.getUint16(offset + 8, true);
    const storedSize = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    if (flags & HAS_DATA_DESCRIPTOR) break;
    const nameStart = offset + LOCAL_FILE_HEADER_LENGTH;
    const dataStart = nameStart + nameLength + extraLength;
    const name = strFromU8(archive.subarray(nameStart, nameStart + nameLength));
    const data = entryData(
      method,
      archive.subarray(dataStart, dataStart + storedSize)
    );
    if (data != null) entries.push({ name, data });
    offset = dataStart + storedSize;
  }
  return entries;
}

async function extractInto(
  archivePath: string,
  directory: string,
  stdout: PassThrough
): Promise<void> {
  const archive = new Uint8Array(await fsPromises.readFile(archivePath));
  for (const { name, data } of readLocalEntries(archive)) {
    const target = path.resolve(directory, name);
    if (!target.startsWith(directory + path.sep)) continue;
    if (name.endsWith('/')) {
      await fsPromises.mkdir(target, { recursive: true });
      continue;
    }
    await fsPromises.mkdir(path.dirname(target), { recursive: true });
    await fsPromises.writeFile(target, data);
    stdout.write(`x ${name}\n`);
  }
}

function startFakeBsdtar(args: readonly string[], cwd: string): ChildProcess {
  const child = new EventEmitter() as ChildProcess;
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  Object.assign(child, {
    stdout,
    stderr,
    exitCode: null,
    signalCode: null,
    kill: () => true,
  });
  const archivePath = path.resolve(cwd, args[args.length - 1]);
  fakeBsdtar.archives.push(archivePath);
  const finish = (code: number) => {
    Object.assign(child, { exitCode: code });
    child.emit('exit', code, null);
    stdout.end();
    stderr.end();
    child.emit('close', code, null);
  };
  setImmediate(() => {
    extractInto(archivePath, path.resolve(cwd), stdout).then(
      () => finish(0),
      (error: unknown) => {
        stderr.write(`bsdtar: ${String(error)}\n`);
        finish(1);
      }
    );
  });
  return child;
}

export function childProcessWithFakeBsdtar<
  T extends { spawn: typeof realSpawn },
>(actual: T): T {
  const spawn = ((command: string, ...rest: unknown[]) => {
    if (path.basename(command) === 'bsdtar') {
      const [args, options] = rest as [string[], { cwd?: string | URL }];
      return startFakeBsdtar(args, String(options?.cwd ?? process.cwd()));
    }
    return (actual.spawn as (...params: unknown[]) => ChildProcess)(
      command,
      ...rest
    );
  }) as typeof realSpawn;
  return { ...actual, spawn };
}
