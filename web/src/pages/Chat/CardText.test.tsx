import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import CardPreview from './CardPreview';
import CardText from './CardText';

describe('Chat card formatting', () => {
  it('previews readings, entities, line breaks and emphasis on both sides', () => {
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<ruby>今日<rt>こんにち</rt></ruby>は<br>1 < 2',
            back: '<b>Hello</b> &amp; good afternoon',
          },
        ]}
      />
    );
    expect(container.querySelector('ruby rt')?.textContent).toBe('こんにち');
    expect(container.querySelector('br')).not.toBeNull();
    expect(container.textContent).toContain('1 < 2');
    expect(screen.getByText('Hello').tagName).toBe('B');
    expect(container.textContent).toContain('Hello & good afternoon');
  });

  it('never copies active elements, attributes or links from quiz fields', () => {
    const { container } = render(
      <CardPreview
        cards={[
          {
            front:
              '<strong onclick="bad()">Stem</strong><script>bad()</script>',
            back: '',
            correctIndex: 0,
            options: [
              '<a href="https://example.test"><i>A</i></a>',
              '<img src="/bad" />B',
              'C',
              'D',
            ],
            rationale:
              '<ruby style="color:red">字<rt>じ</rt></ruby><iframe src="/bad"></iframe>',
            tags: ['kanji'],
          },
        ]}
      />
    );
    expect(
      container.querySelector('img,script,iframe,a,[onclick],ruby[style]')
    ).toBeNull();
    expect(container.textContent).not.toContain('bad()');
    expect(screen.getByText('A').tagName).toBe('I');
    expect(container.querySelector('ruby rt')?.textContent).toBe('じ');
    expect(screen.getByText('kanji')).toBeInTheDocument();
  });

  it('preserves comparison operators and type parameters', () => {
    render(<CardPreview cards={[{ front: 'a<b', back: 'List<T>' }]} />);
    expect(screen.getByText('a<b')).toBeInTheDocument();
    expect(screen.getByText('List<T>')).toBeInTheDocument();
  });

  it('keeps programming text intact alongside formatting and entities', () => {
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: 'List<T> & Set<U>',
            back: '<code>a<b && c>d</code> &amp; List<T>',
          },
        ]}
      />
    );
    expect(screen.getByText('List<T> & Set<U>')).toBeInTheDocument();
    expect(container.querySelector('code')?.textContent).toBe('a<b && c>d');
    expect(container.textContent).toContain('a<b && c>d & List<T>');
  });

  it('renders lowercase and nested generic types as text inside formatting', () => {
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<code>Map<K, vector<int>></code>',
            back: '<i>a<b</i> and List<string>',
          },
        ]}
      />
    );
    expect(container.querySelector('code')?.textContent).toBe(
      'Map<K, vector<int>>'
    );
    expect(container.textContent).toContain('a<b and List<string>');
  });

  it('distinguishes type parameters from matching HTML element names', () => {
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<code>List<Input> List<Source> Promise<Input></code>',
            back: '<i>List<I></i> <u>Set<U></u> text<BR>next<B>word</B>',
          },
        ]}
      />
    );
    expect(container.querySelector('code')?.textContent).toBe(
      'List<Input> List<Source> Promise<Input>'
    );
    expect(container.querySelector('i')?.textContent).toBe('List<I>');
    expect(container.querySelector('u')?.textContent).toBe('Set<U>');
    expect(container.querySelector('br')).not.toBeNull();
    expect(container.querySelector('b')?.textContent).toBe('word');
  });

  it('pairs mixed-case formatting without losing nested type arguments', () => {
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: 'H<SUB>2</sub>O and x<SUP>2</sup>',
            back: '<I>List<I></I>',
          },
        ]}
      />
    );
    expect(container.querySelector('sub')?.textContent).toBe('2');
    expect(container.querySelector('sup')?.textContent).toBe('2');
    expect(container.querySelector('i')?.textContent).toBe('List<I>');
  });

  it('lets HTML close adjacent paragraphs, list items and ruby readings', () => {
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<p>One<p>Two</p><ul><li>Mercury<li>Venus</li></ul>',
            back: '<ruby>東<rt>とう</rt></ruby><ruby>京<rt>きょう</ruby>',
          },
        ]}
      />
    );
    expect(container.textContent).toContain('OneTwoMercuryVenus');
    expect(container.querySelectorAll('br')).toHaveLength(4);
    expect(
      Array.from(container.querySelectorAll('rt'), (rt) => rt.textContent)
    ).toEqual(['とう', 'きょう']);
  });

  it('keeps literal type arguments in paragraphs and handles omitted final ends', () => {
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<p>List<P></p>',
            back: '<div><p>One<p>Two</div>',
          },
        ]}
      />
    );
    expect(container.textContent).toContain('List<P>');
    expect(container.textContent).toContain('OneTwo');
    expect(container.textContent).not.toContain('<p>');
  });

  it('keeps literal tag answers and spaced type parameters visible', () => {
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: 'const id = <P>(x: P) => x',
            back: '<p>',
          },
          {
            front: '<code>std::vector <P></code>',
            back: '<code>const id = <P>(x: P) => x</code>',
          },
        ]}
      />
    );
    expect(screen.getByText('<p>')).toBeInTheDocument();
    expect(screen.getAllByText('const id = <P>(x: P) => x')).toHaveLength(2);
    expect(container.querySelector('code')?.textContent).toBe(
      'std::vector <P>'
    );
  });

  it('separates implicit paragraphs from literal code in the same field', () => {
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<p><code>std::vector <P></code></p>',
            back: '<code>if x<p and y>q:</code><p>Explanation</p>',
          },
          {
            front: '<p>One</p><p>Two',
            back: '<p>Examples<ul><li>ATP</li></ul>',
          },
        ]}
      />
    );
    expect(
      Array.from(container.querySelectorAll('code'), (code) => code.textContent)
    ).toEqual(['std::vector <P>', 'if x<p and y>q:']);
    expect(container.textContent).toContain('OneTwo');
    expect(container.textContent).toContain('ExamplesATP');
    expect(container.textContent).not.toContain('<p>');
  });

  it('retains paragraph context across lists without consuming a generic function', () => {
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<p>Examples<ul><li>ATP</li></ul><p>Summary',
            back: 'const id = <P>(x: P) => x<ul><li>Identity</li></ul>',
          },
        ]}
      />
    );
    expect(container.textContent).toContain('ExamplesATPSummary');
    expect(container.textContent).toContain(
      'const id = <P>(x: P) => xIdentity'
    );
    expect(container.querySelectorAll('br')).toHaveLength(4);
  });

  it('does not extend an implicit paragraph inside a list or through intervening text', () => {
    const expression = 'const id = <P>(x: P): P => x';
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<p>Examples<ul><li>Identity</li></ul>' + expression,
            back: '<p>Examples<ul><li>' + expression + '</li></ul>',
          },
        ]}
      />
    );
    expect(container.textContent).toContain('ExamplesIdentity' + expression);
    expect(container.textContent).toContain('Examples' + expression);
  });

  it('closes the paragraph at the end of its list item and keeps a typed return literal', () => {
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<p>Examples<ul><li><p>Identity</li></ul>',
            back: '<p>const id = <P>(x: P): P => x</p>',
          },
        ]}
      />
    );
    expect(container.textContent).toContain('ExamplesIdentity');
    expect(container.textContent).toContain('const id = <P>(x: P): P => x');
    expect(container.textContent).not.toContain('<p>');
  });

  it('keeps callback signatures at the start of list items', () => {
    const first = '<P>(fn: (x: P) => P, x: P): P => fn(x)';
    const second = '<P>(get: () => P): P => get()';
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<ul><li>' + first + '</li></ul>',
            back: '<ul><li>' + second + '</li></ul>',
          },
        ]}
      />
    );
    expect(container.textContent).toContain(first);
    expect(container.textContent).toContain(second);
  });

  it.each(['(1) f(x) => x²', '(1) (x) => x + 1', '(A) and (B) => C'])(
    'recognizes a numbered paragraph with a later arrow %s',
    (line) => {
      const { container } = render(
        <CardPreview
          cards={[
            {
              front: '<ul><li><P>' + line + '</li></ul>',
              back: 'Answer',
            },
          ]}
        />
      );
      expect(container.textContent).toContain(line);
      expect(container.textContent).not.toContain('<P>');
      expect(container.querySelectorAll('br')).toHaveLength(2);
    }
  );

  it.each([
    'the answer is (B)',
    'the ratio is (2:1)',
    'ratio is (2:1)',
    'the ratio is (A:B)',
    'ratio is (A:B)',
  ])('keeps the paragraph after %s separate', (phrase) => {
    const { container } = render(
      <CardText
        text={'<ul><li>Quiz (A): ' + phrase + ' => yes<p>=> next</li></ul>'}
      />
    );
    expect(container.textContent).toBe(
      'Quiz (A): ' + phrase + ' => yes=> next'
    );
    expect(screen.getByText('=> next').firstChild?.nodeName).toBe('BR');
  });

  it('ends a formula before the next paragraph, even when that paragraph begins with an arrow', () => {
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<ul><li>Step (A): f(x) => y<p>=> z</li></ul>',
            back: '<div><p>Example (A): f(x) => Step 1<p>=> Step 2</p></div>',
          },
          {
            front: '<ul><li><p>Rule (A): f(x) => x + 1<p>=> f(2) = 3</li></ul>',
            back: 'Answer',
          },
        ]}
      />
    );
    expect(container.textContent).not.toContain('<p>');
    for (const label of ['=> z', '=> Step 2', '=> f(2) = 3']) {
      const paragraph = screen.getByText(label);
      expect(paragraph.querySelector('br')).not.toBeNull();
    }
  });

  it('keeps the paragraph after a numbered label separate from a later arrow', () => {
    const { container } = render(
      <CardText
        text={
          '<ul><li><P>(1): Arrays<p>.map(x => x + 1)</li><li><P>( 2 ): Steps<p>=> Result</li></ul>'
        }
      />
    );
    expect(container.textContent).toBe(
      '(1): Arrays.map(x => x + 1)( 2 ): Steps=> Result'
    );
    expect(screen.getByText('.map(x => x + 1)').previousSibling).not.toBeNull();
    expect(screen.getByText('=> Result').previousSibling).not.toBeNull();
  });

  it('distinguishes paragraphs starting with arrows from tuple return annotations', () => {
    const tuple = '<P>(x: P): [Promise<p>, P] => [resolve(x), x]';
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<div>Step 1<p>=> Step 2</p></div>',
            back: '<ul><li>Cause<p>=> Effect</p></li></ul>',
          },
          { front: '<ul><li>' + tuple + '</li></ul>', back: 'Example' },
        ]}
      />
    );
    expect(screen.getByText('=> Step 2').firstChild?.nodeName).toBe('BR');
    expect(screen.getByText('=> Effect').firstChild?.nodeName).toBe('BR');
    expect(container.textContent).toContain(tuple);
    expect(container.textContent).not.toContain('<p>=>');
  });

  it.each([
    '(x: p): (y: p) => Promise<p> => y => load(y)',
    '(x: p): (f: (v: p) => p) => Promise<p> => f => load(f(x))',
    "(x: unknown): x is () => Promise<p> => typeof x === 'function'",
    '(fn: unknown): fn is () => Promise<p> => isAsync(fn)',
    '(fn: unknown): fn is (v: p) => Promise<p> => isAsync(fn)',
    "Here's a guard (fn: unknown): fn is (v: p) => Promise<p> => check(fn)",
    '(fn: unknown): fn is (/* input */ v: p) => Promise<p> => check(fn)',
    '(\n  // candidate\n  fn: unknown\n): fn is () => Promise<p> => check(fn)',
    '(source: string, // callback to verify\n  fn: unknown): fn is () => Promise<p> => check(fn)',
    '(fn: unknown, re = // opening parenthesis\n  /\\(/): fn is () => Promise<p> => check(fn, re)',
    '(re = /[//)]/, // candidate\n  fn: unknown): fn is () => Promise<p> => check(fn, re)',
    '(fn: unknown, re = /* closing parenthesis */ /\\)/): fn is () => Promise<p> => check(fn, re)',
    '(url = "https://example.org", // candidate\n  fn: unknown): fn is () => Promise<p> => check(fn)',
    "(url = 'https://example.org', // candidate\n  fn: unknown): fn is () => Promise<p> => check(fn)",
    "Here's a guard (url = 'https://example.org', // candidate\n  fn: unknown): fn is () => Promise<p> => check(fn)",
    "James' guard (mode = 'strict', // candidate\n  fn: unknown): fn is () => Promise<p> => check(fn)",
    "Students' guard (label = 'demo', // candidate\n  fn: unknown): fn is () => Promise<p> => check(fn)",
    "(kind = typeof' //', // candidate\n  fn: unknown): fn is () => Promise<p> => check(fn)",
    "Students' guard (kind = typeof' //', // candidate\n  fn: unknown): fn is () => Promise<p> => check(fn)",
    "(kind = typeof' //', // candidate's type\n  fn: unknown): fn is () => Promise<p> => check(fn)",
    "Students' guard (kind = typeof' //', // candidate's type\n  fn: unknown): fn is () => Promise<p> => check(fn)",
    "(Student's note) (// candidate's type\n  fn: unknown): fn is () => Promise<p> => check(fn)",
    "(Students' guard) (label = 'demo', // candidate's type\n  fn: unknown): fn is () => Promise<p> => check(fn)",
    "(Students' example) (label = 'demo', // candidate's type\n  fn: unknown): fn is () => Promise<p> => check(fn)",
    "Students' guard (label = 'demo', re = /\\)/, // candidate\n  fn: unknown): fn is () => Promise<p> => check(fn)",
    '(url = `https://example.org`, // candidate\n  fn: unknown): fn is () => Promise<p> => check(fn)',
    '(str = "say \\"//\\"", // candidate\n  fn: unknown): fn is () => Promise<p> => check(fn)',
    '(fn: unknown, re = /\\(/): fn is () => Promise<p> => check(fn, re)',
    '(fn: unknown, re = /\\)/): fn is () => Promise<p> => check(fn)',
    '(fn: unknown, re = /[/)]/): fn is () => Promise<p> => check(fn, re)',
    '(fn: unknown): fn is (/* delay */ ms: number) => Promise<p> => check(fn)',
    '(a: string, fn: unknown): fn is (v: p) => Promise<p> => check(fn)',
    '(x: p): (fn: unknown) => fn is () => Promise<p> => check(x)',
    '(fn: unknown): fn is (...items: p[]) => Promise<p> => check(fn)',
    '(fn: unknown): fn is ([v]: [p]) => Promise<p> => check(fn)',
    '(fn: unknown): fn is (数: p) => Promise<p> => check(fn)',
    '<T>(x: T): T extends () => Promise<p> ? true : false => check(x)',
    "(x: p): (token: ')') => Promise<p> => token => load(token)",
    '<P>(x: P): (y: P) => Promise<p> => y => load(y)',
    '<P>(x: P): (y: P) => (z: P) => Promise<p> => y => z => load(z)',
  ])('keeps the return type of a callback in %s', (line) => {
    const { container } = render(
      <CardPreview
        cards={[{ front: '<ul><li>' + line + '</li></ul>', back: 'Example' }]}
      />
    );
    expect(container.textContent).toContain(line);
  });

  it('preserves lowercase returns independently and never absorbs the next list item', () => {
    const lines = [
      '(x: p): Promise<p> => resolve(x)',
      '<T>(x: T): Promise<p> => resolve(x)',
      '<P>(x: P): Promise<p> => resolve(x)',
    ];
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<ul><li><P>(A): Alpha<li>[1, 2].map(x => x * 2)</ul>',
            back: '<ul><li><P>(x: P): P<li>[1].map(x => x)</ul>',
          },
          ...lines.map((line) => ({
            front: '<ul><li>' + line + '</li></ul>',
            back: 'Answer',
          })),
        ]}
      />
    );
    for (const line of lines) expect(container.textContent).toContain(line);
    expect(screen.getByText('[1, 2].map(x => x * 2)')).not.toHaveTextContent(
      'Alpha'
    );
    expect(screen.getByText('[1].map(x => x)')).not.toHaveTextContent(
      '(x: P): P'
    );
    expect(container.textContent).not.toContain('<li>');
    expect(container.textContent).not.toContain('<P>(A)');
  });

  it('starts a new line for paragraphs after list text or inline formatting', () => {
    const { container } = render(
      <CardPreview
        cards={[
          {
            front:
              '<ul><li>Mercury<p>First</li><li><b>Venus</b> <p>Second</li></ul>',
            back: 'Answer',
          },
        ]}
      />
    );
    for (const label of ['First', 'Second']) {
      const paragraph = screen.getByText(label);
      expect(paragraph.firstChild?.nodeName).toBe('BR');
    }
    expect(container.textContent).not.toContain('<p>');
  });

  it.each(['<br>', '<br/>', '<br />', '<BR>', '<Br class="break">'])(
    'keeps a lowercase generic and does not scan across %s',
    (br) => {
      const fn = '<P>(x: P): Promise<p> => resolve(x)';
      const { container } = render(
        <CardPreview
          cards={[
            {
              front: '<div><P>(A): Alpha' + br + '(B) => C</div>',
              back: '<ul><li>' + fn + '</li></ul>',
            },
          ]}
        />
      );
      expect(container.textContent).toContain(fn);
      expect(container.textContent).not.toContain('<P>(A)');
      expect(container.textContent).toContain('(A): Alpha(B) => C');
      expect(container.querySelector('br')).not.toBeNull();
    }
  );

  it('keeps generic returns and respects paragraphs after list text', () => {
    const callbacks = [
      '<P>(x: P): Promise<P | null> => Promise.resolve(x)',
      '<P>(x: P): <P extends string>(v: P) => P => v => v',
      '<P>(xs: P[]): Array<P> extends Array<infer T> ? T : never => xs[0]',
      '<P>(x): Array<P> extends Array<infer T> ? T : never => x',
      '<P>(x): Promise<P & Item> => resolve(x)',
    ];
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<ul><li>' + callbacks.join('</li><li>') + '</li></ul>',
            back: 'Answer',
          },
          {
            front: '<ul><li>Mercury<p>First</li><li>Venus<p>Second</li></ul>',
            back: '<ul><li>Mercury<p>First<li>Venus<p>Second</ul>',
          },
          {
            front: '<ul><li><P>(a): first<li>(b) => second</ul>',
            back: '<div><P>(A): Alpha<p>(B) => C</div>',
          },
          {
            front: '<div>' + '<P>(A): Read this '.repeat(256) + '</div>',
            back: 'Answer',
          },
        ]}
      />
    );
    for (const fn of callbacks) expect(container.textContent).toContain(fn);
    expect(
      container.textContent?.match(/MercuryFirstVenusSecond/g)
    ).toHaveLength(2);
    expect(container.textContent).toContain('(a): first(b) => second');
    expect(container.textContent).toContain('(A): Alpha(B) => C');
    expect(container.textContent).toContain('(A): Read this '.repeat(256));
    expect(container.textContent).not.toMatch(/<p>\([aA]\)/);
    expect(container.textContent).not.toContain('<P>(A)');
    expect(container.textContent).not.toContain('<P>(a)');
  });

  it('keeps nested return types but stops at the next paragraph or list item', () => {
    const callback = '<P>(x: P): <P>(y: P) => P => y => y';
    const object =
      '<P>(x: P): { value: P, id: <P>(v: P) => P } => ({ value: x, id: v => v })';
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<ul><li>' + callback + '</li></ul>',
            back: '<ul><li>' + object + '</li></ul>',
          },
          {
            front:
              '<div><P>(1): Pick a type <p>Example <T>(x: T): T => x</div>',
            back: '<ul><li><P>(1): first<li>x => x</ul>',
          },
        ]}
      />
    );
    expect(container.textContent).toContain(callback);
    expect(container.textContent).toContain(object);
    expect(container.textContent).toContain(
      '(1): Pick a type Example <T>(x: T): T => x'
    );
    expect(container.textContent).toContain('(1): firstx => x');
    expect(container.textContent).not.toContain('<P>(1)');
  });

  it('keeps long lists of numbered paragraphs separate from a later typed arrow', () => {
    const line = '(1): Pick a return type';
    const fn = '<P>(value: P): Promise<P> => resolve(value)';
    const { container } = render(
      <CardPreview
        cards={[
          {
            front:
              '<ul>' +
              ('<li><P>' + line + '</li>').repeat(256) +
              '<li>' +
              fn +
              '</li></ul>',
            back: '<ul><li><P>(get()): Try this</li><li>' + fn + '</li></ul>',
          },
          {
            front: '<div>' + '<P>(2): Read this '.repeat(256) + fn + '</div>',
            back: 'Answer',
          },
        ]}
      />
    );
    expect(container.textContent).toContain(line.repeat(256) + fn);
    expect(container.textContent).toContain('(get()): Try this' + fn);
    expect(container.textContent).toContain('(2): Read this '.repeat(256) + fn);
    expect(container.textContent?.match(/<P>/g)).toHaveLength(6);
  });

  it('keeps type parameters when a regex default escapes a parenthesis', () => {
    const first =
      '<P>(s: string, parse: (v: string) => P, sep = /\\(/) => s.split(sep).map(parse)';
    const second = '<P>(x: P, pattern = /\\)/) => x';
    const third =
      'const matches = <P>(value: P, re = /\\(/) => re.test(String(value))';
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<ul><li>' + first + '</li><li>' + second + '</li></ul>',
            back: '<p>' + third + '</p>',
          },
        ]}
      />
    );
    for (const line of [first, second, third])
      expect(container.textContent).toContain(line);
  });

  it('keeps parentheses in a regex character class out of the signature', () => {
    const first = '<P>(value: P, re = /\\([^)]*$/) => re.test(String(value))';
    const second = '<P>(s: string, re = /\\([^)]+/) => s.match(re)';
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<ul><li>' + first + '</li></ul>',
            back: '<ul><li>' + second + '</li></ul>',
          },
        ]}
      />
    );
    expect(container.textContent).toContain(first);
    expect(container.textContent).toContain(second);
  });

  it('recognizes regex call arguments and slashes inside character classes', () => {
    const first = '<P>(s: P, parts = String(s).split(/=/)) => parts';
    const second = '<P>(x: P, re = /[/)]/) => x';
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<ul><li>' + first + '</li></ul>',
            back: '<ul><li>' + second + '</li></ul>',
          },
        ]}
      />
    );
    expect(container.textContent).toContain(first);
    expect(container.textContent).toContain(second);
  });

  it('does not read a trailing slash in a fallback argument as a regex opener', () => {
    const line =
      '<P>(s: P, sep?: RegExp, parts = String(s).split(sep ?? /,/)) => parts';
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<ul><li>' + line + '</li></ul>',
            back: '<ul><li>' + line.replace('??', '||') + '</li></ul>',
          },
        ]}
      />
    );
    expect(container.textContent).toContain(line);
    expect(container.textContent).toContain(line.replace('??', '||'));
  });

  it('separates regex fallbacks from division and handles escaped delimiters', () => {
    const first =
      '<P>(s: P, sep?: RegExp, parts = String(s).split(sep ?? /,/)) => parts.length / 2';
    const second = '<P>(x: P, re = /\\<[)]/) => x';
    const { container } = render(
      <CardPreview
        cards={[
          {
            front:
              '<ul><li>' +
              first +
              '</li><li>' +
              first.replace('??', '||') +
              '</li></ul>',
            back: '<ul><li>' + second + '</li></ul>',
          },
        ]}
      />
    );
    expect(container.textContent).toContain(first);
    expect(container.textContent).toContain(first.replace('??', '||'));
    expect(container.textContent).toContain(second);
  });

  it('recognizes regex alternatives in conditional expressions', () => {
    const line =
      '<P>(s: P, sep?: RegExp, parts = String(s).split(sep ? sep : /, ?/)) => parts.length / 2';
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<ul><li>' + line + '</li></ul>',
            back: 'Answer',
          },
        ]}
      />
    );
    expect(container.textContent).toContain(line);
  });

  it('keeps a regex closing slash separate from division after the parameter list', () => {
    const line =
      '<P>(s: P, local = !/^https?:/.test(String(s))) => local ? 0 : 1 / 2';
    const { container } = render(
      <CardPreview
        cards={[
          {
            front: '<ul><li>' + line + '</li></ul>',
            back: 'Answer',
          },
        ]}
      />
    );
    expect(container.textContent).toContain(line);
  });

  it('keeps escaped examples as text', () => {
    const { container } = render(
      <CardPreview cards={[{ front: '&lt;b&gt;', back: 'x < y' }]} />
    );
    expect(container.querySelector('b')).toBeNull();
    expect(screen.getByText('<b>')).toBeInTheDocument();
    expect(screen.getByText('x < y')).toBeInTheDocument();
  });

  it('renders fields packed with tag-like text in linear time', () => {
    const code = '<P>(x): '.repeat(25_000);
    const { container } = render(
      <>
        <CardText text={'<code>' + code + '</code>'} />
        <CardText text={'<P>(/[' + '(/['.repeat(66_000)} />
        <CardText text={'<li x=' + '<p x='.repeat(40_000)} />
        <CardText text={' '.repeat(100_000) + '<p x='.repeat(20_000)} />
      </>
    );
    expect(container.querySelector('code')?.textContent).toBe(code);
  }, 20_000);

  it.each([
    ['ends inside the signature window', 494, true],
    ['ends past the signature window', 495, false],
  ])('keeps a generic parameter list that %s', (_label, length, literal) => {
    const line = '<P>(' + 'a'.repeat(length) + ') => a';
    const { container } = render(
      <CardText text={'<ul><li>' + line + '</li></ul>'} />
    );
    expect(container.textContent?.includes(line)).toBe(literal);
  });

  it.each([
    [
      'a return type at the length limit',
      '<P>(x: P): ' + 'P'.repeat(198) + ' => x',
      true,
    ],
    [
      'a return type past the length limit',
      '<P>(x: P): ' + 'P'.repeat(199) + ' => x',
      false,
    ],
    [
      'a regex default at the length limit',
      '<P>(x: P, re = /[)]' + 'a'.repeat(96) + '/) => x',
      true,
    ],
    [
      'a regex default past the length limit',
      '<P>(x: P, re = /[)]' + 'a'.repeat(97) + '/) => x',
      false,
    ],
  ])('reads %s', (_label, line, literal) => {
    const { container } = render(
      <CardText text={'<ul><li>' + line + '</li></ul>'} />
    );
    expect(container.textContent?.includes(line)).toBe(literal);
  });

  it.each([
    ['at the prefix limit', 196, false],
    ['past the prefix limit', 197, true],
  ])(
    'reads a paragraph that opens a list item %s',
    (_label, spaces, literal) => {
      const { container } = render(
        <CardText text={'<ul><li>' + ' '.repeat(spaces) + '<p>One</li></ul>'} />
      );
      expect(container.textContent?.includes('<p>One')).toBe(literal);
    }
  );
});
