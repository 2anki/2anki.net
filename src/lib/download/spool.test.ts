import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { pruneStaleSpoolFiles, spoolBytes } from './spool';
import { openDownload } from './spoolLedger';

describe('pruneStaleSpoolFiles', () => {
  let spoolDir: string;

  beforeEach(() => {
    spoolDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spool-prune-'));
  });

  afterEach(() => {
    fs.rmSync(spoolDir, { recursive: true, force: true });
  });

  it('removes a build directory a crashed process left behind, keeping fresh entries', async () => {
    const staleBuild = path.join(spoolDir, 'build-stale');
    fs.mkdirSync(staleBuild);
    fs.writeFileSync(path.join(staleBuild, '0.apkg'), 'old');
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(staleBuild, twoHoursAgo, twoHoursAgo);
    const fresh = path.join(spoolDir, 'selection-1-fresh.zip');
    fs.writeFileSync(fresh, 'new');

    await pruneStaleSpoolFiles(spoolDir);

    expect(fs.readdirSync(spoolDir)).toEqual(['selection-1-fresh.zip']);
  });

  it('keeps an old file that is still being downloaded', async () => {
    const serving = path.join(spoolDir, 'selection-1-serving-2.zip');
    fs.writeFileSync(serving, 'old');
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(serving, twoHoursAgo, twoHoursAgo);
    const close = openDownload('1', 'selection-1-serving-2.zip', 3);

    await pruneStaleSpoolFiles(spoolDir);
    close?.();

    expect(fs.readdirSync(spoolDir)).toEqual(['selection-1-serving-2.zip']);
  });
});

describe('spoolBytes', () => {
  let spoolDir: string;

  beforeEach(() => {
    spoolDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spool-bytes-'));
  });

  afterEach(() => {
    fs.rmSync(spoolDir, { recursive: true, force: true });
  });

  it('adds up built files and the decks inside build directories', async () => {
    fs.writeFileSync(path.join(spoolDir, 'selection-1-a-2.zip'), 'x'.repeat(5));
    const build = path.join(spoolDir, 'build-1');
    fs.mkdirSync(build);
    fs.writeFileSync(path.join(build, '0.apkg'), 'x'.repeat(7));
    fs.writeFileSync(path.join(build, '1.apkg'), 'x'.repeat(11));

    expect(await spoolBytes(spoolDir)).toBe(23);
  });

  it('leaves out the files it is told are counted elsewhere', async () => {
    fs.writeFileSync(path.join(spoolDir, 'selection-1-a-2.zip'), 'x'.repeat(5));
    fs.writeFileSync(path.join(spoolDir, 'selection-2-b-2.zip'), 'x'.repeat(7));

    expect(await spoolBytes(spoolDir, new Set(['selection-1-a-2.zip']))).toBe(
      7
    );
  });

  it('counts nothing for a spool that does not exist yet', async () => {
    expect(await spoolBytes(path.join(spoolDir, 'absent'))).toBe(0);
  });
});
