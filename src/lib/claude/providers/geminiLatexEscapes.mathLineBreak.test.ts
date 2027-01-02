import { escapeRawLatexBackslashes } from './geminiLatexEscapes';

function parsed(reply: string) {
  return JSON.parse(escapeRawLatexBackslashes(reply));
}

describe('LaTeX line breaks inside bare math', () => {
  it('keeps both backslashes of a line break inside display math', () => {
    const reply = String.raw`[{"name":"\[ \begin{bmatrix} 1 \\ 2 \end{bmatrix} \]","back":"x"}]`;

    expect(parsed(reply)).toEqual([
      {
        name: String.raw`\[ \begin{bmatrix} 1 \\ 2 \end{bmatrix} \]`,
        back: 'x',
      },
    ]);
  });

  it('keeps both backslashes of a line break inside inline math', () => {
    const reply = String.raw`[{"name":"\( a \\ b \)"}]`;

    expect(parsed(reply)).toEqual([{ name: String.raw`\( a \\ b \)` }]);
  });

  it('still ends the string when a line break sits before the closing quote', () => {
    const reply = String.raw`[{"name":"\( a \\"},{"name":"b"}]`;

    expect(parsed(reply)).toEqual([
      { name: String.raw`\( a \\` },
      { name: 'b' },
    ]);
  });

  it('leaves an escaped backslash after closed math byte for byte', () => {
    const reply = String.raw`[{"name":"\(a\) \\frac"}]`;

    expect(escapeRawLatexBackslashes(reply)).toBe(
      String.raw`[{"name":"\\(a\\) \\frac"}]`
    );
  });

  it('leaves a correctly escaped reply byte for byte', () => {
    const reply = String.raw`[{"name":"\\[ \\begin{bmatrix} 1 \\\\ 2 \\end{bmatrix} \\]","back":"\\(\\frac{1}{2}\\)"}]`;

    expect(escapeRawLatexBackslashes(reply)).toBe(reply);
  });
});
