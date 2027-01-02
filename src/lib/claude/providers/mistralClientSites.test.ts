import fs from 'node:fs';
import path from 'node:path';

const SRC_ROOT = path.resolve(__dirname, '../../..');
const PROVIDERS_DIR = 'src/lib/claude/providers/';

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    const isSource =
      entry.name.endsWith('.ts') && !/\.test\.tsx?$/.test(entry.name);
    return isSource ? [full] : [];
  });
}

function filesOutsideProvidersMatching(pattern: RegExp): string[] {
  return sourceFiles(SRC_ROOT)
    .map((file) => ({
      file,
      relative: path
        .relative(path.dirname(SRC_ROOT), file)
        .split(path.sep)
        .join('/'),
    }))
    .filter(({ relative }) => !relative.startsWith(PROVIDERS_DIR))
    .filter(({ relative }) => !relative.startsWith('src/test/'))
    .filter(({ file }) => pattern.test(fs.readFileSync(file, 'utf8')))
    .map(({ relative }) => relative)
    .sort((a, b) => a.localeCompare(b));
}

describe('where the server talks to Mistral', () => {
  it('builds the Mistral provider only through resolveCardModelProvider', () => {
    expect(
      filesOutsideProvidersMatching(/createMistralCardModelProvider\s*\(/)
    ).toEqual([]);
  });

  it('calls the Mistral API only inside the providers', () => {
    expect(filesOutsideProvidersMatching(/api\.mistral\.ai/)).toEqual([]);
  });

  it('reads the Mistral key only where the provider is offered and built', () => {
    expect(filesOutsideProvidersMatching(/MISTRAL_API_KEY/)).toEqual([]);
  });
});
