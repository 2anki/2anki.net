import {
  truncateFileNameToCodePoints,
  truncateToCodePoints,
} from './truncateToCodePoints';

const GRINNING = '\u{1F600}';

function hasLoneSurrogate(value: string): boolean {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
    value
  );
}

describe('truncateToCodePoints', () => {
  it('returns a value at the limit unchanged', () => {
    const value = 'a'.repeat(255);

    expect(truncateToCodePoints(value, 255)).toBe(value);
  });

  it('cuts a longer value to the limit', () => {
    expect(truncateToCodePoints('a'.repeat(300), 255)).toBe('a'.repeat(255));
  });

  it('counts an astral character as one, as Postgres does', () => {
    const value = GRINNING.repeat(255);

    expect(truncateToCodePoints(value, 255)).toBe(value);
  });

  it('keeps a surrogate pair whole when it straddles the cut', () => {
    const value = 'a'.repeat(254) + GRINNING + 'tail';

    const cut = truncateToCodePoints(value, 255);

    expect(cut).toBe('a'.repeat(254) + GRINNING);
    expect(hasLoneSurrogate(cut)).toBe(false);
  });
});

describe('truncateFileNameToCodePoints', () => {
  it('returns a name at the limit unchanged', () => {
    const name = 'a'.repeat(251) + '.pdf';

    expect(truncateFileNameToCodePoints(name, 255)).toBe(name);
  });

  it('cuts the stem and keeps the extension', () => {
    const cut = truncateFileNameToCodePoints('a'.repeat(300) + '.pdf', 255);

    expect(cut).toBe('a'.repeat(251) + '.pdf');
  });

  it('keeps a surrogate pair whole at the cut and keeps the extension', () => {
    const name = 'a'.repeat(250) + GRINNING + GRINNING + 'tail.pdf';

    const cut = truncateFileNameToCodePoints(name, 255);

    expect(cut).toBe('a'.repeat(250) + GRINNING + '.pdf');
    expect(Array.from(cut)).toHaveLength(255);
    expect(hasLoneSurrogate(cut)).toBe(false);
  });

  it('cuts a name with no extension like any other text', () => {
    expect(truncateFileNameToCodePoints('a'.repeat(300), 255)).toBe(
      'a'.repeat(255)
    );
  });

  it('drops an extension too long to be one rather than keep it whole', () => {
    const name = 'a'.repeat(10) + '.' + 'b'.repeat(300);

    const cut = truncateFileNameToCodePoints(name, 255);

    expect(cut).toBe(name.slice(0, 255));
  });
});
