import path from 'node:path';
import {
  capFileNameBytes,
  getSafeFilename,
  MAX_FILE_NAME_BYTES,
  toDownloadBasename,
  truncateToBytes,
} from './getSafeFilename';

const JAPANESE_STEM = '細胞生物学の講義ノート第三回まとめ'
  .repeat(6)
  .slice(0, 100);

function stemOf(name: string): string {
  return name.slice(0, name.length - path.extname(name).length);
}

describe('capFileNameBytes', () => {
  it.each(['notes.pdf', 'Übung 3 細胞.pptx', 'a'.repeat(196) + '.pdf', ''])(
    'returns a name of at most the cap unchanged: %j',
    (name) => {
      expect(capFileNameBytes(name)).toBe(name);
    }
  );

  it.each(['.pdf', '.pptx', '.html'])(
    'keeps the %s extension of a 100-character Japanese name',
    (extension) => {
      const name = `${JAPANESE_STEM}${extension}`;

      const capped = capFileNameBytes(name);

      expect(Buffer.byteLength(name, 'utf8')).toBeGreaterThan(255);
      expect(path.extname(capped)).toBe(extension);
      expect(Buffer.byteLength(capped, 'utf8')).toBeLessThanOrEqual(
        MAX_FILE_NAME_BYTES
      );
    }
  );

  it('cuts on a code-point boundary, so the kept part is a prefix of the original', () => {
    const name = `${JAPANESE_STEM}.pdf`;

    const kept = stemOf(capFileNameBytes(name)).replace(/-[0-9a-f]{8}$/, '');

    expect(kept.length).toBeGreaterThan(0);
    expect(JAPANESE_STEM.startsWith(kept)).toBe(true);
    expect(Buffer.from(kept, 'utf8').toString('utf8')).toBe(kept);
  });

  it('cuts a 4-byte emoji name without leaving half a character', () => {
    const name = `${'🧬'.repeat(80)}.pdf`;

    const kept = stemOf(capFileNameBytes(name)).replace(/-[0-9a-f]{8}$/, '');

    expect(kept).toMatch(/^(🧬)+$/u);
  });

  it('gives two long names that share their first 200 bytes different capped names', () => {
    const first = capFileNameBytes(`${JAPANESE_STEM} 1.pptx`);
    const second = capFileNameBytes(`${JAPANESE_STEM} 2.pptx`);

    expect(first).not.toBe(second);
  });

  it('caps the same name to the same result every time', () => {
    const name = `${JAPANESE_STEM}.html`;

    expect(capFileNameBytes(name)).toBe(capFileNameBytes(name));
  });

  it('caps a name whose only dot starts a very long tail without an extension', () => {
    const name = `notes.${'x'.repeat(300)}`;

    const capped = capFileNameBytes(name);

    expect(Buffer.byteLength(capped, 'utf8')).toBeLessThanOrEqual(
      MAX_FILE_NAME_BYTES
    );
    expect(capped.startsWith('notes.')).toBe(true);
  });
});

test('returns filename without slashes', () => {
  expect(getSafeFilename('x/y/z')).toBe('x-y-z');
});

test('replaces backslashes with dashes', () => {
  expect(getSafeFilename('x\\y\\z')).toBe('x-y-z');
});

test('replaces null bytes with dashes', () => {
  expect(getSafeFilename('x\0y')).toBe('x-y');
});

describe('truncateToBytes', () => {
  test('returns name unchanged when within byte limit', () => {
    expect(truncateToBytes('hello', 200)).toBe('hello');
  });

  test('truncates ASCII-only name at the byte limit', () => {
    const long = 'a'.repeat(300);
    const result = truncateToBytes(long, 200);
    expect(result).toBe('a'.repeat(200));
    expect(Buffer.byteLength(result, 'utf8')).toBeLessThanOrEqual(200);
  });

  test('does not split a multi-byte German codepoint (ä = 2 bytes)', () => {
    const long = 'ä'.repeat(150);
    const result = truncateToBytes(long, 200);
    expect(Buffer.byteLength(result, 'utf8')).toBeLessThanOrEqual(200);
    expect(result).not.toContain('�');
    expect(result).toMatch(/^ä+$/);
  });

  test('does not split a 3-byte CJK codepoint', () => {
    const long = '中'.repeat(100);
    const result = truncateToBytes(long, 200);
    expect(Buffer.byteLength(result, 'utf8')).toBeLessThanOrEqual(200);
    expect(result).not.toContain('�');
    expect(result).toMatch(/^中+$/);
  });

  test('real German quiz question over 255 bytes truncates cleanly', () => {
    const heading =
      'Engramm-Quiz: Welche der folgenden Aussagen über die synaptische Plastizität ist korrekt? ' +
      'A) LTP erhöht die Anzahl der AMPA-Rezeptoren B) LTD verstärkt die synaptische Übertragung ' +
      'C) Calcium spielt keine Rolle D) NMDA-Rezeptoren sind nicht beteiligt';
    const result = truncateToBytes(heading, 200);
    expect(Buffer.byteLength(result, 'utf8')).toBeLessThanOrEqual(200);
    expect(result).not.toContain('�');
    expect(result.length).toBeGreaterThan(0);
  });

  test('returns empty string for empty input', () => {
    expect(truncateToBytes('', 200)).toBe('');
  });
});

describe('toDownloadBasename', () => {
  test.each([
    ['PEDİATRİ', 'PEDİATRİ'],
    ['Speicheldrüsen Lernkarten', 'Speicheldrüsen Lernkarten'],
    ['漢字 01', '漢字 01'],
    ['Здравствуйте', 'Здравствуйте'],
    ['नमस्ते', 'नमस्ते'],
    ['deck-v2_final.1', 'deck-v2_final.1'],
  ])('keeps %s readable', (input, expected) => {
    expect(toDownloadBasename(input)).toBe(expected);
  });

  test.each([
    ['../../etc/passwd', '.._.._etc_passwd'],
    ['a\\b', 'a_b'],
    ['say "hi"', 'say _hi_'],
    ["it's", 'it_s'],
    ['line\r\nbreak', 'line__break'],
    ['tab\there', 'tab_here'],
    ['nul\0byte', 'nul_byte'],
    ['semi;colon', 'semi_colon'],
  ])('strips unsafe characters from %j', (input, expected) => {
    expect(toDownloadBasename(input)).toBe(expected);
  });
});
