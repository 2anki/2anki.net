import hljs from 'highlight.js';

import { highlightCode } from './highlightCode';

const CODE = 'int main() { return 0; }';

describe('highlightCode Notion language aliases', () => {
  it.each([
    ['C++', 'cpp'],
    ['Java/C/C++/C#', 'cpp'],
    [' C# ', 'csharp'],
    ['Objective-C', 'objectivec'],
    ['Shell', 'bash'],
    ['Docker', 'dockerfile'],
    ['Visual Basic', 'vbnet'],
  ])('highlights the Notion language %s as %s', (notionName, hljsName) => {
    const expected = hljs.highlight(CODE, {
      language: hljsName,
      ignoreIllegals: true,
    }).value;

    expect(highlightCode(CODE, notionName)).toBe(expected);
  });

  it('renders the Notion language Plain Text as escaped text', () => {
    expect(highlightCode('a < b', 'Plain Text')).toBe('a &lt; b');
  });
});
