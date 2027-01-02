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

describe('where the server talks to Anthropic outside the provider interface', () => {
  it('builds a card model provider only through resolveCardModelProvider', () => {
    expect(
      filesOutsideProvidersMatching(/createAnthropicCardModelProvider\s*\(/)
    ).toEqual([]);
  });

  it('constructs the Anthropic client only in the shared client factory', () => {
    expect(filesOutsideProvidersMatching(/new Anthropic\s*\(/)).toEqual([
      'src/lib/claude/ClaudeService.ts',
    ]);
  });

  it('calls the Messages API directly only from the signed-out AI preview', () => {
    expect(
      filesOutsideProvidersMatching(/\.messages\.(create|stream)\s*\(/)
    ).toEqual(['src/lib/claude/aiPreview.ts']);
  });
});

describe('where the server talks to OpenAI', () => {
  it('builds the OpenAI provider only through resolveCardModelProvider', () => {
    expect(
      filesOutsideProvidersMatching(/createOpenAICardModelProvider\s*\(/)
    ).toEqual([]);
  });

  it('constructs the OpenAI client only inside the providers', () => {
    expect(filesOutsideProvidersMatching(/new OpenAI\s*\(/)).toEqual([]);
  });

  it('calls the Responses API only inside the providers', () => {
    expect(
      filesOutsideProvidersMatching(/\.responses\.(create|stream)\s*\(/)
    ).toEqual([]);
  });
});

describe('where the server talks to Gemini', () => {
  it('builds the Gemini provider only through resolveCardModelProvider', () => {
    expect(
      filesOutsideProvidersMatching(/createGeminiCardModelProvider\s*\(/)
    ).toEqual([]);
  });

  it('constructs the Gemini client only inside the providers', () => {
    expect(filesOutsideProvidersMatching(/new GoogleGenAI\s*\(/)).toEqual([]);
  });

  it('calls generateContent only inside the providers', () => {
    expect(
      filesOutsideProvidersMatching(
        /\.models\.(generateContent|generateContentStream)\s*\(/
      )
    ).toEqual([]);
  });
});
