import { describe, it, expect } from 'vitest';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emitTokushohoPage } from './prerenderLandingPages';

describe('prerendered /tokushoho', () => {
  it('prerenders the full street address', () => {
    const buildDir = mkdtempSync(join(tmpdir(), '2anki-tokushoho-'));
    copyFileSync(
      join(__dirname, '..', 'index.html'),
      join(buildDir, 'index.html')
    );

    emitTokushohoPage(buildDir);

    const html = readFileSync(
      join(buildDir, 'tokushoho', 'index.html'),
      'utf8'
    );
    rmSync(buildDir, { recursive: true, force: true });
    expect(html).toContain(
      'c/o Alexander Alemayhu, Bukken Bruses vei 3, 0851 Oslo, Norway'
    );
  });
});
