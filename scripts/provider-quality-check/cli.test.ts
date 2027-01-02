import fs from 'node:fs';
import path from 'node:path';

import { parseCliArgs } from './cli';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseCliArgs', () => {
  it('creates no directory when --out is not given', () => {
    const mkdtemp = vi.spyOn(fs, 'mkdtempSync');

    const options = parseCliArgs(['--dry-run']);

    expect(options).toMatchObject({ dryRun: true, outDir: undefined });
    expect(mkdtemp).not.toHaveBeenCalled();
  });

  it('resolves the --out directory it is given', () => {
    const options = parseCliArgs(['--out', 'quality-out']);

    expect(options.outDir).toBe(path.resolve('quality-out'));
  });
});
