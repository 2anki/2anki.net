import path from 'path';
import fs from 'fs';
import { BUILD_DIR } from '../../lib/constants';

// The deploy rebuilds web/build in place (vite empties outDir first) while the
// live color keeps serving from the same checkout, so a per-request disk read
// returned 503 "The site is being updated" on every page load for the length of
// the web build — 1 to 15 per deploy. Each process keeps the first index it
// reads: the page then always matches the asset hashes of the build that
// process booted with, and the blue-green swap is what moves users to the next.
const cachedFiles = new Map<string, string>();

export function resetIndexFileCacheForTesting(): void {
  cachedFiles.clear();
}

const readBuildFile = (name: string): string | null => {
  const cached = cachedFiles.get(name);
  if (cached != null) return cached;
  try {
    const html = fs.readFileSync(path.join(BUILD_DIR, name), 'utf8');
    cachedFiles.set(name, html);
    return html;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw err;
  }
};

export const getIndexFileContents = (): string | null =>
  readBuildFile('index.html');

// The home page with its text already in #root, written by
// web/scripts/prerenderHomePage.ts.
export const getHomeFileContents = (): string | null =>
  readBuildFile('home.html');
