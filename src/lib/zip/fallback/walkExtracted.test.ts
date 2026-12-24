import fs from 'fs';
import os from 'os';
import path from 'path';

import { walkExtracted } from './walkExtracted';

describe('walkExtracted', () => {
  let root: string;
  const unlimited = {
    maxBytes: Infinity,
    maxEntries: Infinity,
    maxTotalEntries: Infinity,
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'walk-extracted-'));
  });

  afterEach(() => {
    for (const locked of ['locked', 'a/locked']) {
      const lockedPath = path.join(root, locked);
      if (fs.existsSync(lockedPath)) fs.chmodSync(lockedPath, 0o700);
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('counts every entry of any type, whatever its name, directories apart', async () => {
    fs.mkdirSync(path.join(root, 'empty'));
    fs.writeFileSync(path.join(root, 'tar_stdout.log'), 'xy');
    fs.writeFileSync(path.join(root, 'upload-copy'), 'abc');
    fs.symlinkSync('/nowhere', path.join(root, 'link'));

    await expect(walkExtracted(root, unlimited)).resolves.toEqual({
      totals: { entries: 3, directories: 1, bytes: 5 + '/nowhere'.length },
      failed: false,
    });
  });

  it('returns the totals it reached alongside an unreadable directory', async () => {
    fs.writeFileSync(path.join(root, 'big.bin'), Buffer.alloc(5000));
    fs.mkdirSync(path.join(root, 'a', 'locked'), { recursive: true });
    fs.chmodSync(path.join(root, 'a', 'locked'), 0o000);

    await expect(walkExtracted(root, unlimited)).resolves.toEqual({
      totals: { entries: 1, directories: 2, bytes: 5000 },
      failed: true,
    });
  });

  it('fails when the extraction directory itself is gone', async () => {
    await expect(
      walkExtracted(path.join(root, 'missing'), unlimited)
    ).resolves.toEqual({
      totals: { entries: 0, directories: 0, bytes: 0 },
      failed: true,
    });
  });

  it('stops counting once a limit is passed', async () => {
    for (let n = 0; n < 20; n++) {
      fs.writeFileSync(path.join(root, `page${n}.html`), 'x');
    }

    const { totals, failed } = await walkExtracted(root, {
      maxBytes: Infinity,
      maxEntries: 3,
      maxTotalEntries: Infinity,
    });

    expect(totals.entries).toBe(4);
    expect(failed).toBe(false);
  });

  it('stops counting once directories pass the total ceiling', async () => {
    for (let n = 0; n < 20; n++) {
      fs.mkdirSync(path.join(root, `dir${n}`));
    }

    const { totals } = await walkExtracted(root, {
      maxBytes: Infinity,
      maxEntries: Infinity,
      maxTotalEntries: 3,
    });

    expect(totals).toEqual({ entries: 0, directories: 4, bytes: 0 });
  });
});
