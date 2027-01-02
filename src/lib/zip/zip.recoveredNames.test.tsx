import { vi, type MockedFunction } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { strToU8, zipSync } from 'fflate';

import { ZipHandler } from './zip';
import CardOption from '../parser/Settings';
import { processAndPrepareArchiveData } from './fallback/processAndPrepareArchiveData';
import { unlimitedZipPhotoReads } from '../../test/fakes/zipPhotoReads';

type RecoveredFiles = Awaited<ReturnType<typeof processAndPrepareArchiveData>>;
const recoveredFiles = vi.hoisted(() => vi.fn());

vi.mock('./fallback/processAndPrepareArchiveData', () => ({
  processAndPrepareArchiveData: async (...args: unknown[]) => {
    const found = await recoveredFiles(...args);
    return { files: found, entries: found.length, directories: 0 };
  },
}));

const mockedFallback = recoveredFiles as MockedFunction<
  (
    ...args: Parameters<typeof processAndPrepareArchiveData>
  ) => Promise<RecoveredFiles['files']>
>;

function buildZip(files: Record<string, string>): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const [name, contents] of Object.entries(files)) {
    entries[name] = strToU8(contents);
  }
  return zipSync(entries);
}

function truncatedUpload(): Uint8Array {
  const zip = buildZip({ 'page.html': '<p>hi</p>' });
  return zip.slice(0, zip.length - 30);
}

async function recover(handler: ZipHandler) {
  await handler.build(
    truncatedUpload(),
    false,
    new CardOption({}),
    fs.mkdtempSync(path.join(os.tmpdir(), 'ziphandler-recovered-names-'))
  );
}

const unreadableNames = [
  '../escape.html',
  '/etc/abs.html',
  'C:/win.html',
  'a/../../up.html',
  '.hidden.html',
  '__MACOSX/Notes/._x.html',
  'Notes/__MACOSX/y.html',
  '..\\back.html',
];

describe('ZipHandler recovered entry names', () => {
  beforeEach(() => {
    mockedFallback.mockReset();
  });

  it('keeps only the safe, visible names the fallback recovered', async () => {
    mockedFallback.mockResolvedValue([
      ...unreadableNames.map((name) => ({ name, contents: '<p>no</p>' })),
      { name: 'ok.html', contents: '<p>yes</p>' },
    ]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      20
    );

    await recover(handler);

    expect(handler.getFileNames()).toEqual(['ok.html']);
  });

  it('does not open a recovered nested zip whose name escapes the archive', async () => {
    mockedFallback.mockResolvedValue([
      {
        name: '../part.zip',
        contents: buildZip({ 'Inner Page.html': '<p>inner</p>' }),
      },
      { name: 'ok.html', contents: '<p>yes</p>' },
    ]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      20
    );

    await recover(handler);

    expect(handler.getFileNames()).toEqual(['ok.html']);
    expect(mockedFallback).toHaveBeenCalledTimes(1);
  });
});
