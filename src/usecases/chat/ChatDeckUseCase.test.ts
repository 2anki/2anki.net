import { vi, type Mock } from 'vitest';
import {
  ChatDeckUseCase,
  looksLikeCloze,
  transformBlankToCloze,
  normalizeBasicCard,
  stripClozeFromStem,
  type ChatDeckCard,
} from './ChatDeckUseCase';
import CustomExporter from '../../lib/parser/exporters/CustomExporter';
import UsersRepository from '../../data_layer/UsersRepository';
import { MonthlyLimitError } from '../users/CheckMonthlyCardLimitUseCase';

vi.mock('../../lib/parser/exporters/CustomExporter');

const usersRepo = {
  getCardUsage: vi
    .fn()
    .mockResolvedValue({ cards_used: 0, month_started_at: null }),
  incrementCardUsage: vi.fn().mockResolvedValue(0),
} as unknown as UsersRepository;

const OWNER = { userId: 42, isPaying: true } as const;

function buildDeckUseCase(repo: UsersRepository = usersRepo) {
  return new ChatDeckUseCase(repo);
}

describe('stripClozeFromStem', () => {
  it('replaces a single cloze span with a blank', () => {
    expect(
      stripClozeFromStem(
        'Spring Boot uses {{c1::auto-configuration}} to detect deps.'
      )
    ).toBe('Spring Boot uses _____ to detect deps.');
  });

  it('replaces multiple cloze spans with separate blanks', () => {
    expect(stripClozeFromStem('{{c1::HTTP}} runs over {{c2::TCP}}.')).toBe(
      '_____ runs over _____.'
    );
  });

  it('leaves a stem without cloze syntax unchanged', () => {
    expect(stripClozeFromStem('Which protocol runs over TCP?')).toBe(
      'Which protocol runs over TCP?'
    );
  });

  it('does not reveal the deleted answer text', () => {
    const out = stripClozeFromStem(
      'Spring Boot uses {{c1::auto-configuration}} to detect deps.'
    );
    expect(out).not.toContain('auto-configuration');
    expect(out).not.toContain('{{c');
  });
});

describe('ChatDeckUseCase.execute MCQ handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (CustomExporter as unknown as Mock).mockImplementation(function () {
      return {
        configure: vi.fn(),
        save: vi.fn().mockResolvedValue(Buffer.from('apkg')),
      };
    });
  });

  it.each([
    'the answer is (B)',
    'the ratio is (2:1)',
    'ratio is (2:1)',
    'the ratio is (A:B)',
    'ratio is (A:B)',
  ])('keeps the paragraph after %s separate', async (phrase) => {
    await buildDeckUseCase().execute({
      ...OWNER,
      deckName: 'Examples',
      cards: [
        {
          front: '<ul><li>Quiz (A): ' + phrase + ' => yes<p>=> next</li></ul>',
          back: 'Answer',
        },
      ],
    });
    const configure = (CustomExporter as unknown as Mock).mock.results[0].value
      .configure as Mock;
    expect(configure.mock.calls[0][0][0].cards[0].name).toBe(
      '<ul><li>Quiz (A): ' + phrase + ' =&gt; yes<p>=&gt; next</p></li></ul>'
    );
  });

  it('ends a formula before the next paragraph, even when that paragraph begins with an arrow', async () => {
    await buildDeckUseCase().execute({
      ...OWNER,
      deckName: 'Examples',
      cards: [
        {
          front: '<ul><li>Step (A): f(x) => y<p>=> z</li></ul>',
          back: '<div><p>Example (A): f(x) => Step 1<p>=> Step 2</p></div>',
        },
        {
          front: '<ul><li><p>Rule (A): f(x) => x + 1<p>=> f(2) = 3</li></ul>',
          back: 'Answer',
        },
      ],
    });
    const configure = (CustomExporter as unknown as Mock).mock.results[0].value
      .configure as Mock;
    expect(configure.mock.calls[0][0][0].cards).toMatchObject([
      {
        name: '<ul><li>Step (A): f(x) =&gt; y<p>=&gt; z</p></li></ul>',
        back: '<div><p>Example (A): f(x) =&gt; Step 1</p><p>=&gt; Step 2</p></div>',
      },
      {
        name: '<ul><li><p>Rule (A): f(x) =&gt; x + 1</p><p>=&gt; f(2) = 3</p></li></ul>',
      },
    ]);
  });

  it('keeps the paragraph after a numbered label separate from a later arrow', async () => {
    await buildDeckUseCase().execute({
      ...OWNER,
      deckName: 'Examples',
      cards: [
        {
          front:
            '<ul><li><P>(1): Arrays<p>.map(x => x + 1)</li><li><P>( 2 ): Steps<p>=> Result</li></ul>',
          back: 'Example',
        },
      ],
    });
    const configure = (CustomExporter as unknown as Mock).mock.results[0].value
      .configure as Mock;
    expect(configure.mock.calls[0][0][0].cards[0].name).toBe(
      '<ul><li><p>(1): Arrays</p><p>.map(x =&gt; x + 1)</p></li><li><p>( 2 ): Steps</p><p>=&gt; Result</p></li></ul>'
    );
  });

  it('distinguishes paragraphs starting with arrows from tuple return annotations', async () => {
    const tuple = '<P>(x: P): [Promise<p>, P] => [resolve(x), x]';
    await buildDeckUseCase().execute({
      ...OWNER,
      deckName: 'Examples',
      cards: [
        {
          front: '<div>Step 1<p>=> Step 2</p></div>',
          back: '<ul><li>Cause<p>=> Effect</p></li></ul>',
        },
        { front: '<ul><li>' + tuple + '</li></ul>', back: 'Example' },
      ],
    });
    const configure = (CustomExporter as unknown as Mock).mock.results[0].value
      .configure as Mock;
    expect(configure.mock.calls[0][0][0].cards).toMatchObject([
      {
        name: '<div>Step 1<p>=&gt; Step 2</p></div>',
        back: '<ul><li>Cause<p>=&gt; Effect</p></li></ul>',
      },
      {
        name: '<ul><li>&lt;P&gt;(x: P): [Promise&lt;p&gt;, P] =&gt; [resolve(x), x]</li></ul>',
      },
    ]);
  });

  it('preserves lowercase returns independently and never absorbs the next list item', async () => {
    const lines = [
      '(x: p): Promise<p> => resolve(x)',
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
      '<T>(x: T): Promise<p> => resolve(x)',
      '<P>(x: P): Promise<p> => resolve(x)',
    ];
    await buildDeckUseCase().execute({
      ...OWNER,
      deckName: 'Lists',
      cards: lines
        .map((line) => ({
          front: '<ul><li><P>(A): Alpha<li>[1, 2].map(x => x * 2)</ul>',
          back: '<ul><li>' + line + '</li></ul>',
        }))
        .concat([
          {
            front: '<ul><li><P>(x: P): P<li>[1].map(x => x)</ul>',
            back: 'List',
          },
        ]),
    });
    const configure = (CustomExporter as unknown as Mock).mock.results[0].value
      .configure as Mock;
    expect(configure.mock.calls[0][0][0].cards).toMatchObject([
      ...lines.map((line) => ({
        name: '<ul><li><p>(A): Alpha</p></li><li>[1, 2].map(x =&gt; x * 2)</li></ul>',
        back:
          '<ul><li>' +
          line.replaceAll('<', '&lt;').replaceAll('>', '&gt;') +
          '</li></ul>',
      })),
      { name: '<ul><li><p>(x: P): P</p></li><li>[1].map(x =&gt; x)</li></ul>' },
    ]);
  });

  it('separates examples across line breaks and keeps lowercase generic arguments', async () => {
    const breaks = ['<br>', '<br/>', '<br />', '<BR>', '<Br class="break">'];
    await buildDeckUseCase().execute({
      ...OWNER,
      deckName: 'Types',
      cards: breaks.map((br) => ({
        front: '<div><P>(A): Alpha' + br + '(B) => C</div>',
        back: '<ul><li><P>(x: P): Promise<p> => resolve(x)</li></ul>',
      })),
    });
    const configure = (CustomExporter as unknown as Mock).mock.results[0].value
      .configure as Mock;
    expect(configure.mock.calls[0][0][0].cards).toMatchObject(
      breaks.map(() => ({
        name: '<div><p>(A): Alpha<br />(B) =&gt; C</p></div>',
        back: '<ul><li>&lt;P&gt;(x: P): Promise&lt;p&gt; =&gt; resolve(x)</li></ul>',
      }))
    );
  });

  it('keeps generic returns and respects paragraphs after list text', async () => {
    const callbacks = [
      '<P>(x: P): Promise<P | null> => Promise.resolve(x)',
      '<P>(x: P): <P extends string>(v: P) => P => v => v',
      '<P>(xs: P[]): Array<P> extends Array<infer T> ? T : never => xs[0]',
      '<P>(x): Array<P> extends Array<infer T> ? T : never => x',
      '<P>(x): Promise<P & Item> => resolve(x)',
    ];
    const items = '<ul><li>Mercury<p>First</li><li>Venus<p>Second</li></ul>';
    const implicit = '<ul><li>Mercury<p>First<li>Venus<p>Second</ul>';
    const labels = '<P>(A): Alpha<p>(B) => C';
    await buildDeckUseCase().execute({
      ...OWNER,
      deckName: 'Examples',
      cards: [
        ...callbacks.map((fn) => ({
          front: '<ul><li>' + fn + '</li></ul>',
          back: 'Answer',
        })),
        { front: items, back: implicit },
        {
          front: '<ul><li><P>(a): first<li>(b) => second</ul>',
          back: '<div>' + labels + '</div>',
        },
        {
          front: '<div>' + '<P>(A): Read this '.repeat(256) + '</div>',
          back: 'Answer',
        },
      ],
    });
    const configure = (CustomExporter as unknown as Mock).mock.results[0].value
      .configure as Mock;
    const parsed =
      '<ul><li>Mercury<p>First</p></li><li>Venus<p>Second</p></li></ul>';
    expect(configure.mock.calls[0][0][0].cards).toMatchObject([
      ...callbacks.map((fn) => ({
        name:
          '<ul><li>' +
          fn
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;') +
          '</li></ul>',
      })),
      { name: parsed, back: parsed },
      {
        name: '<ul><li><p>(a): first</p></li><li>(b) =&gt; second</li></ul>',
        back: '<div><p>(A): Alpha</p><p>(B) =&gt; C</p></div>',
      },
      { name: '<div>' + '<p>(A): Read this </p>'.repeat(256) + '</div>' },
    ]);
  });

  it('preserves nested generic returns without taking arrows from the next paragraph or list item', async () => {
    const callback = '<P>(x: P): <P>(y: P) => P => y => y';
    const object =
      '<P>(x: P): { value: P, id: <P>(v: P) => P } => ({ value: x, id: v => v })';
    await buildDeckUseCase().execute({
      ...OWNER,
      deckName: 'Types',
      cards: [
        {
          front: '<ul><li>' + callback + '</li></ul>',
          back: '<ul><li>' + object + '</li></ul>',
        },
        {
          front: '<div><P>(1): Pick a type <p>Example <T>(x: T): T => x</div>',
          back: '<ul><li><P>(1): first<li>x => x</ul>',
        },
      ],
    });
    const configure = (CustomExporter as unknown as Mock).mock.results[0].value
      .configure as Mock;
    const literal = (text: string) =>
      '<ul><li>' +
      text.replaceAll('<', '&lt;').replaceAll('>', '&gt;') +
      '</li></ul>';
    expect(configure.mock.calls[0][0][0].cards).toMatchObject([
      { name: literal(callback), back: literal(object) },
      {
        name: '<div><p>(1): Pick a type </p><p>Example &lt;T&gt;(x: T): T =&gt; x</p></div>',
        back: '<ul><li><p>(1): first</p></li><li>x =&gt; x</li></ul>',
      },
    ]);
  });

  it('exports long numbered lists without reading an arrow from a later item', async () => {
    const fn = '<P>(value: P): Promise<P> => resolve(value)';
    await buildDeckUseCase().execute({
      ...OWNER,
      deckName: 'Types',
      cards: [
        {
          front:
            '<ul>' +
            '<li><P>(1): Pick a return type</li>'.repeat(256) +
            '<li>' +
            fn +
            '</li></ul>',
          back: '<ul><li><P>(get()): Try this</li><li>' + fn + '</li></ul>',
        },
        {
          front: '<div>' + '<P>(2): Read this '.repeat(256) + fn + '</div>',
          back: 'Answer',
        },
      ],
    });
    const configure = (CustomExporter as unknown as Mock).mock.results[0].value
      .configure as Mock;
    const literal =
      '&lt;P&gt;(value: P): Promise&lt;P&gt; =&gt; resolve(value)';
    const lastItem = '<li>' + literal + '</li></ul>';
    expect(configure.mock.calls[0][0][0].cards).toMatchObject([
      {
        name:
          '<ul>' +
          '<li><p>(1): Pick a return type</p></li>'.repeat(256) +
          lastItem,
        back: '<ul><li><p>(get()): Try this</p></li>' + lastItem,
      },
      {
        name:
          '<div>' +
          '<p>(2): Read this </p>'.repeat(255) +
          '<p>(2): Read this ' +
          literal +
          '</p></div>',
        back: 'Answer',
      },
    ]);
  });

  it('keeps formatting, literal examples and cloze fields without active content in the exported deck', async () => {
    await buildDeckUseCase().execute({
      ...OWNER,
      deckName: 'Study',
      templateSlug: 'cloze',
      cards: [
        {
          front:
            '<ruby style="color:red">日<rt>にち</rt></ruby><img src="https://example.test/image">',
          back: '<b onclick="bad()">Day</b><script>bad()</script>',
        },
        {
          front: '<code>Map<K, vector<int>></code>',
          back: '<i>a<b</i> and List<string>',
        },
        {
          front: '<code>List<Input> List<Source> Promise<Input></code>',
          back: '<i>List<I></i> <u>Set<U></u>',
        },
        {
          front: 'H<SUB>2</sub>O and x<SUP>2</sup>',
          back: '<I>List<I></I>',
        },
        {
          front: '<p>One<p>Two</p><ul><li>Mercury<li>Venus</li></ul>',
          back: '<ruby>東<rt>とう</rt></ruby><ruby>京<rt>きょう</ruby>',
        },
        {
          front: '<p>List<P></p>',
          back: '<div><p>One<p>Two</div>',
        },
        { front: 'const id = <P>(x: P) => x', back: '<p>' },
        {
          front: '<code>std::vector <P></code>',
          back: '<code>const id = <P>(x: P) => x</code>',
        },
        {
          front: '<p><code>std::vector <P></code></p>',
          back: '<code>if x<p and y>q:</code><p>Explanation</p>',
        },
        {
          front: '<p>One</p><p>Two',
          back: '<p>Examples<ul><li>ATP</li></ul>',
        },
        {
          front: '<p>Examples<ul><li>ATP</li></ul><p>Summary',
          back: 'const id = <P>(x: P) => x<ul><li>Identity</li></ul>',
        },
        {
          front:
            '<p>Examples<ul><li>Identity</li></ul>const id = <P>(x: P): P => x',
          back: '<p>Examples<ul><li>const id = <P>(x: P): P => x</li></ul>',
        },
        {
          front: '<p>Examples<ul><li><p>Identity</li></ul>',
          back: '<p>const id = <P>(x: P): P => x</p>',
        },
        {
          front: '<ul><li><P>(fn: (x: P) => P, x: P): P => fn(x)</li></ul>',
          back: '<ul><li><P>(get: () => P): P => get()</li></ul>',
        },
        {
          front: '<ul><li><P>(1) f(x) => x²</li></ul>',
          back: '<ul><li><P>(A) and (B) => C</li><li><P>(1) (x) => x + 1</li></ul>',
        },
        {
          front:
            '<ul><li><P>(s: string, parse: (v: string) => P, sep = /\\(/) => s.split(sep).map(parse)</li><li><P>(x: P, pattern = /\\)/) => x</li></ul>',
          back: '<p>const matches = <P>(value: P, re = /\\(/) => re.test(String(value))</p>',
        },
        {
          front:
            '<ul><li><P>(value: P, re = /\\([^)]*$/) => re.test(String(value))</li></ul>',
          back: '<ul><li><P>(s: string, re = /\\([^)]+/) => s.match(re)</li></ul>',
        },
        {
          front:
            '<ul><li><P>(s: P, parts = String(s).split(/=/)) => parts</li></ul>',
          back: '<ul><li><P>(x: P, re = /[/)]/) => x</li></ul>',
        },
        {
          front:
            '<ul><li><P>(s: P, sep?: RegExp, parts = String(s).split(sep ?? /,/)) => parts</li></ul>',
          back: '<ul><li><P>(s: P, sep?: RegExp, parts = String(s).split(sep || /,/)) => parts</li></ul>',
        },
        {
          front:
            '<ul><li><P>(s: P, sep?: RegExp, parts = String(s).split(sep ?? /,/)) => parts.length / 2</li></ul>',
          back: '<ul><li><P>(x: P, re = /\\<[)]/) => x</li></ul>',
        },
        {
          front:
            '<ul><li><P>(s: P, sep?: RegExp, parts = String(s).split(sep ? sep : /, ?/)) => parts.length / 2</li></ul>',
          back: 'Answer',
        },
        {
          front:
            '<ul><li><P>(s: P, local = !/^https?:/.test(String(s))) => local ? 0 : 1 / 2</li></ul>',
          back: 'Answer',
        },
        { front: 'List<T> & Set<U>', back: 'a<b && c>d' },
        { front: '{{c1::<i>Water</i>}}', back: '' },
        {
          front: '<a href="https://example.test/">Choose</a>',
          back: '',
          options: ['A', 'B', 'C', 'D'],
          correctIndex: 0,
          rationale: '<strong>Yes</strong><iframe src="/bad"></iframe>',
        },
      ],
    });
    const configure = (CustomExporter as unknown as Mock).mock.results[0].value
      .configure as Mock;
    expect(configure.mock.calls[0][0][0].cards).toMatchObject([
      { name: '<ruby>日<rt>にち</rt></ruby>', back: '<b>Day</b>' },
      {
        name: '<code>Map&lt;K, vector&lt;int&gt;&gt;</code>',
        back: '<i>a&lt;b</i> and List&lt;string&gt;',
      },
      {
        name: '<code>List&lt;Input&gt; List&lt;Source&gt; Promise&lt;Input&gt;</code>',
        back: '<i>List&lt;I&gt;</i> <u>Set&lt;U&gt;</u>',
      },
      {
        name: 'H<sub>2</sub>O and x<sup>2</sup>',
        back: '<i>List&lt;I&gt;</i>',
      },
      {
        name: '<p>One</p><p>Two</p><ul><li>Mercury</li><li>Venus</li></ul>',
        back: '<ruby>東<rt>とう</rt></ruby><ruby>京<rt>きょう</rt></ruby>',
      },
      {
        name: '<p>List&lt;P&gt;</p>',
        back: '<div><p>One</p><p>Two</p></div>',
      },
      { name: 'const id = &lt;P&gt;(x: P) =&gt; x', back: '&lt;p&gt;' },
      {
        name: '<code>std::vector &lt;P&gt;</code>',
        back: '<code>const id = &lt;P&gt;(x: P) =&gt; x</code>',
      },
      {
        name: '<p><code>std::vector &lt;P&gt;</code></p>',
        back: '<code>if x&lt;p and y&gt;q:</code><p>Explanation</p>',
      },
      {
        name: '<p>One</p><p>Two</p>',
        back: '<p>Examples</p><ul><li>ATP</li></ul>',
      },
      {
        name: '<p>Examples</p><ul><li>ATP</li></ul><p>Summary</p>',
        back: 'const id = &lt;P&gt;(x: P) =&gt; x<ul><li>Identity</li></ul>',
      },
      {
        name: '<p>Examples</p><ul><li>Identity</li></ul>const id = &lt;P&gt;(x: P): P =&gt; x',
        back: '<p>Examples</p><ul><li>const id = &lt;P&gt;(x: P): P =&gt; x</li></ul>',
      },
      {
        name: '<p>Examples</p><ul><li><p>Identity</p></li></ul>',
        back: '<p>const id = &lt;P&gt;(x: P): P =&gt; x</p>',
      },
      {
        name: '<ul><li>&lt;P&gt;(fn: (x: P) =&gt; P, x: P): P =&gt; fn(x)</li></ul>',
        back: '<ul><li>&lt;P&gt;(get: () =&gt; P): P =&gt; get()</li></ul>',
      },
      {
        name: '<ul><li><p>(1) f(x) =&gt; x²</p></li></ul>',
        back: '<ul><li><p>(A) and (B) =&gt; C</p></li><li><p>(1) (x) =&gt; x + 1</p></li></ul>',
      },
      {
        name: '<ul><li>&lt;P&gt;(s: string, parse: (v: string) =&gt; P, sep = /\\(/) =&gt; s.split(sep).map(parse)</li><li>&lt;P&gt;(x: P, pattern = /\\)/) =&gt; x</li></ul>',
        back: '<p>const matches = &lt;P&gt;(value: P, re = /\\(/) =&gt; re.test(String(value))</p>',
      },
      {
        name: '<ul><li>&lt;P&gt;(value: P, re = /\\([^)]*$/) =&gt; re.test(String(value))</li></ul>',
        back: '<ul><li>&lt;P&gt;(s: string, re = /\\([^)]+/) =&gt; s.match(re)</li></ul>',
      },
      {
        name: '<ul><li>&lt;P&gt;(s: P, parts = String(s).split(/=/)) =&gt; parts</li></ul>',
        back: '<ul><li>&lt;P&gt;(x: P, re = /[/)]/) =&gt; x</li></ul>',
      },
      {
        name: '<ul><li>&lt;P&gt;(s: P, sep?: RegExp, parts = String(s).split(sep ?? /,/)) =&gt; parts</li></ul>',
        back: '<ul><li>&lt;P&gt;(s: P, sep?: RegExp, parts = String(s).split(sep || /,/)) =&gt; parts</li></ul>',
      },
      {
        name: '<ul><li>&lt;P&gt;(s: P, sep?: RegExp, parts = String(s).split(sep ?? /,/)) =&gt; parts.length / 2</li></ul>',
        back: '<ul><li>&lt;P&gt;(x: P, re = /\\&lt;[)]/) =&gt; x</li></ul>',
      },
      {
        name: '<ul><li>&lt;P&gt;(s: P, sep?: RegExp, parts = String(s).split(sep ? sep : /, ?/)) =&gt; parts.length / 2</li></ul>',
        back: 'Answer',
      },
      {
        name: '<ul><li>&lt;P&gt;(s: P, local = !/^https?:/.test(String(s))) =&gt; local ? 0 : 1 / 2</li></ul>',
        back: 'Answer',
      },
      {
        name: 'List&lt;T&gt; &amp; Set&lt;U&gt;',
        back: 'a&lt;b &amp;&amp; c&gt;d',
      },
      { name: '{{c1::<i>Water</i>}}', cloze: true },
      {
        name: 'Choose',
        back: '<strong>Yes</strong>',
        options: ['A', 'B', 'C', 'D'],
      },
    ]);
  });

  it('passes mcq:true with options and correctIndices to the exporter for MCQ cards', async () => {
    const useCase = buildDeckUseCase();
    await useCase.execute({
      ...OWNER,
      deckName: 'Quiz',
      cards: [
        {
          front: 'Which enzyme?',
          back: '',
          options: ['Lipase', 'Amylase', 'Protease', 'Lactase'],
          correctIndex: 1,
          rationale: 'Amylase hydrolyses starch.',
        },
      ],
    });

    const Mock = CustomExporter as unknown as Mock;
    const configure = Mock.mock.results[0].value.configure as Mock;
    const deckInfo = configure.mock.calls[0][0] as Array<{
      cards: Array<{
        mcq?: boolean;
        options?: string[];
        correctIndices?: number[];
        back: string;
      }>;
    }>;
    expect(deckInfo[0].cards[0]).toMatchObject({
      mcq: true,
      options: ['Lipase', 'Amylase', 'Protease', 'Lactase'],
      correctIndices: [1],
      back: 'Amylase hydrolyses starch.',
    });
  });

  it('keeps basic shape for cards without MCQ fields', async () => {
    const useCase = buildDeckUseCase();
    await useCase.execute({
      ...OWNER,
      deckName: 'Mix',
      cards: [{ front: 'Q', back: 'A' }],
    });
    const Mock = CustomExporter as unknown as Mock;
    const configure = Mock.mock.results[0].value.configure as Mock;
    const deckInfo = configure.mock.calls[0][0] as Array<{
      cards: Array<{ mcq?: boolean; back: string }>;
    }>;
    expect(deckInfo[0].cards[0].mcq).toBeUndefined();
    expect(deckInfo[0].cards[0].back).toBe('A');
  });

  it('passes per-card tags through to the exporter', async () => {
    const useCase = buildDeckUseCase();
    await useCase.execute({
      ...OWNER,
      deckName: 'Tagged',
      cards: [
        { front: 'Capital?', back: 'Oslo', tags: ['geography', 'norway'] },
        { front: '2+2', back: '4' },
      ],
    });
    const Mock = CustomExporter as unknown as Mock;
    const configure = Mock.mock.results[0].value.configure as Mock;
    const deckInfo = configure.mock.calls[0][0] as Array<{
      cards: Array<{ tags: string[] }>;
    }>;
    expect(deckInfo[0].cards[0].tags).toEqual(['geography', 'norway']);
    expect(deckInfo[0].cards[1].tags).toEqual([]);
  });
});

describe('ChatDeckUseCase.execute basic-and-reversed template', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (CustomExporter as unknown as Mock).mockImplementation(function () {
      return {
        configure: vi.fn(),
        save: vi.fn().mockResolvedValue(Buffer.from('apkg')),
      };
    });
  });

  it('duplicates cards with swapped front/back when templateSlug is basic-and-reversed', async () => {
    const useCase = buildDeckUseCase();
    await useCase.execute({
      ...OWNER,
      deckName: 'Reversed',
      templateSlug: 'basic-and-reversed',
      cards: [{ front: 'Q', back: 'A' }],
    });
    const Mock = CustomExporter as unknown as Mock;
    const configure = Mock.mock.results[0].value.configure as Mock;
    const deckInfo = configure.mock.calls[0][0] as Array<{
      cards: Array<ChatDeckCard & { name: string; back: string }>;
    }>;
    expect(deckInfo[0].cards).toHaveLength(2);
    expect(deckInfo[0].cards[0]).toMatchObject({ name: 'Q', back: 'A' });
    expect(deckInfo[0].cards[1]).toMatchObject({ name: 'A', back: 'Q' });
  });

  it('does not add reversed card when back is empty', async () => {
    const useCase = buildDeckUseCase();
    await useCase.execute({
      ...OWNER,
      deckName: 'Empty back set',
      templateSlug: 'basic-and-reversed',
      cards: [{ front: 'A standalone prompt with no answer', back: '' }],
    });
    const Mock = CustomExporter as unknown as Mock;
    const configure = Mock.mock.results[0].value.configure as Mock;
    const deckInfo = configure.mock.calls[0][0] as Array<{
      cards: Array<{ name: string }>;
    }>;
    expect(deckInfo[0].cards).toHaveLength(1);
  });

  it('does not expand when templateSlug is basic', async () => {
    const useCase = buildDeckUseCase();
    await useCase.execute({
      ...OWNER,
      deckName: 'Basic set',
      templateSlug: 'basic',
      cards: [{ front: 'Q', back: 'A' }],
    });
    const Mock = CustomExporter as unknown as Mock;
    const configure = Mock.mock.results[0].value.configure as Mock;
    const deckInfo = configure.mock.calls[0][0] as Array<{
      cards: Array<{ name: string }>;
    }>;
    expect(deckInfo[0].cards).toHaveLength(1);
  });
});

describe('ChatDeckUseCase.execute cloze content under a basic template label', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (CustomExporter as unknown as Mock).mockImplementation(function () {
      return {
        configure: vi.fn(),
        save: vi.fn().mockResolvedValue(Buffer.from('apkg')),
      };
    });
  });

  it('exports a normalized basic card when stray cloze content arrives under templateSlug basic', async () => {
    const useCase = buildDeckUseCase();
    await useCase.execute({
      ...OWNER,
      deckName: 'Mismatched',
      templateSlug: 'basic',
      cards: [{ front: 'The capital of France is {{c1::Paris}}.', back: '' }],
    });
    const Mock = CustomExporter as unknown as Mock;
    const configure = Mock.mock.results[0].value.configure as Mock;
    const deckInfo = configure.mock.calls[0][0] as Array<{
      cards: Array<{ cloze: boolean; name: string; back: string }>;
    }>;
    expect(deckInfo[0].cards[0].cloze).toBe(false);
    expect(deckInfo[0].cards[0].name).not.toContain('{{c');
    expect(deckInfo[0].cards[0].back).not.toContain('{{c');
    expect(deckInfo[0].cards[0].name).toBe('The capital of France is [...].');
    expect(deckInfo[0].cards[0].back).toBe('Paris');
  });

  it('normalizes stray cloze when templateSlug is basic-and-reversed', async () => {
    const useCase = buildDeckUseCase();
    await useCase.execute({
      ...OWNER,
      deckName: 'Reversed mismatch',
      templateSlug: 'basic-and-reversed',
      cards: [{ front: 'The capital of France is {{c1::Paris}}.', back: '' }],
    });
    const Mock = CustomExporter as unknown as Mock;
    const configure = Mock.mock.results[0].value.configure as Mock;
    const deckInfo = configure.mock.calls[0][0] as Array<{
      cards: Array<{ cloze: boolean; name: string; back: string }>;
    }>;
    for (const card of deckInfo[0].cards) {
      expect(card.cloze).toBe(false);
      expect(card.name).not.toContain('{{c');
      expect(card.back).not.toContain('{{c');
    }
  });

  it('keeps cloze:true when templateSlug is cloze', async () => {
    const useCase = buildDeckUseCase();
    await useCase.execute({
      ...OWNER,
      deckName: 'Cloze deck',
      templateSlug: 'cloze',
      cards: [{ front: 'The capital of France is {{c1::Paris}}.', back: '' }],
    });
    const Mock = CustomExporter as unknown as Mock;
    const configure = Mock.mock.results[0].value.configure as Mock;
    const deckInfo = configure.mock.calls[0][0] as Array<{
      cards: Array<{ cloze: boolean; name: string }>;
    }>;
    expect(deckInfo[0].cards[0].cloze).toBe(true);
    expect(deckInfo[0].cards[0].name).toBe(
      'The capital of France is {{c1::Paris}}.'
    );
  });
});

describe('normalizeBasicCard', () => {
  it('converts a single cloze front into a blanked front with the answer on the back', () => {
    expect(
      normalizeBasicCard({
        front: 'The capital of {{c1::France}} is Paris.',
        back: '',
      })
    ).toEqual({
      front: 'The capital of [...] is Paris.',
      back: 'France',
    });
  });

  it('joins multiple cloze answers on the back and blanks each on the front', () => {
    expect(
      normalizeBasicCard({
        front: '{{c1::Mitochondria}} is the {{c2::powerhouse}} of the cell.',
        back: '',
      })
    ).toEqual({
      front: '[...] is the [...] of the cell.',
      back: 'Mitochondria, powerhouse',
    });
  });

  it('strips HTML-embedded cloze markers while keeping surrounding markup', () => {
    expect(
      normalizeBasicCard({ front: '<p>Capital: {{c1::Oslo}}</p>', back: '' })
    ).toEqual({
      front: '<p>Capital: [...]</p>',
      back: 'Oslo',
    });
  });

  it('leaves a plain front/back card untouched', () => {
    const card = { front: 'What is the capital of Norway?', back: 'Oslo' };
    expect(normalizeBasicCard(card)).toEqual(card);
  });
});

describe('looksLikeCloze', () => {
  it('returns true for a single cloze marker', () => {
    expect(looksLikeCloze('Paris is the capital of {{c1::France}}')).toBe(true);
  });

  it('returns true for multi-digit cloze numbers', () => {
    expect(looksLikeCloze('{{c12::elephant}} memory')).toBe(true);
  });

  it('returns true when more than one cloze marker is present', () => {
    expect(
      looksLikeCloze(
        '{{c1::mitochondria}} is the {{c2::powerhouse}} of the cell'
      )
    ).toBe(true);
  });

  it('returns true when the marker is embedded in HTML', () => {
    expect(looksLikeCloze('<p>What is <b>{{c1::Paris}}</b>?</p>')).toBe(true);
  });

  it('returns false on plain Q/A text', () => {
    expect(looksLikeCloze('What is the capital of France?')).toBe(false);
  });

  it('returns false when only the opening braces are present', () => {
    expect(looksLikeCloze('Render {{ as braces}}')).toBe(false);
  });

  it('returns false when cloze marker has no digit', () => {
    expect(looksLikeCloze('{{c::Paris}} broken syntax')).toBe(false);
  });

  it('returns false on an empty string', () => {
    expect(looksLikeCloze('')).toBe(false);
  });
});

describe('transformBlankToCloze', () => {
  it('rewrites a single ___ blank with the back content as {{c1::...}}', () => {
    expect(
      transformBlankToCloze({
        front: 'The Norwegian word for hunting is ___.',
        back: 'jakt',
      })
    ).toEqual({
      front: 'The Norwegian word for hunting is {{c1::jakt}}.',
      back: '',
    });
  });

  it('only rewrites the first blank when the front has multiple', () => {
    expect(
      transformBlankToCloze({
        front: 'A ___ eats ___ for breakfast.',
        back: 'cat',
      })
    ).toEqual({
      front: 'A {{c1::cat}} eats ___ for breakfast.',
      back: '',
    });
  });

  it('leaves the card unchanged when front already uses canonical cloze syntax', () => {
    const card = {
      front: 'The capital of {{c1::France}} is Paris.',
      back: '',
    };
    expect(transformBlankToCloze(card)).toEqual(card);
  });

  it('leaves the card unchanged when there is no blank pattern in the front', () => {
    const card = { front: 'What is the capital of France?', back: 'Paris' };
    expect(transformBlankToCloze(card)).toEqual(card);
  });

  it('leaves the card unchanged when back is empty or whitespace-only', () => {
    const card = { front: 'A ___ is a furry pet.', back: '   ' };
    expect(transformBlankToCloze(card)).toEqual(card);
  });

  it('trims surrounding whitespace from the back content before substitution', () => {
    expect(
      transformBlankToCloze({
        front: 'Hjort means ___ in English.',
        back: '  deer  ',
      })
    ).toEqual({
      front: 'Hjort means {{c1::deer}} in English.',
      back: '',
    });
  });

  it('accepts 2-or-more underscores as a blank marker', () => {
    expect(
      transformBlankToCloze({
        front: 'Two underscores too: __',
        back: 'still works',
      })
    ).toEqual({
      front: 'Two underscores too: {{c1::still works}}',
      back: '',
    });
  });
});

describe('ChatDeckUseCase.execute monthly card limit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (CustomExporter as unknown as Mock).mockImplementation(function () {
      return {
        configure: vi.fn(),
        save: vi.fn().mockResolvedValue(Buffer.from('apkg')),
      };
    });
  });

  function buildRepo(cardsUsed: number) {
    return {
      getCardUsage: vi
        .fn()
        .mockResolvedValue({ cards_used: cardsUsed, month_started_at: null }),
      incrementCardUsage: vi.fn().mockResolvedValue(0),
    } as unknown as UsersRepository;
  }

  const twoCards: ChatDeckCard[] = [
    { front: 'Q1', back: 'A1' },
    { front: 'Q2', back: 'A2' },
  ];

  it('throws MonthlyLimitError for a free user over the cap and does not build or record usage', async () => {
    const repo = buildRepo(99);
    const useCase = buildDeckUseCase(repo);

    await expect(
      useCase.execute({
        deckName: 'Over the cap',
        cards: twoCards,
        userId: 42,
        isPaying: false,
      })
    ).rejects.toBeInstanceOf(MonthlyLimitError);

    expect(CustomExporter).not.toHaveBeenCalled();
    expect(repo.incrementCardUsage).not.toHaveBeenCalled();
  });

  it('carries cards_used, limit, and reset_on on the thrown MonthlyLimitError', async () => {
    const repo = buildRepo(99);
    const useCase = buildDeckUseCase(repo);

    const error = await useCase
      .execute({
        deckName: 'Over the cap',
        cards: twoCards,
        userId: 42,
        isPaying: false,
      })
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(MonthlyLimitError);
    const limitError = error as MonthlyLimitError;
    expect(limitError.cards_used).toBe(99);
    expect(limitError.limit).toBe(100);
    expect(typeof limitError.reset_on).toBe('string');
  });

  it('builds and records the request card count for a free user under the cap', async () => {
    const repo = buildRepo(10);
    const useCase = buildDeckUseCase(repo);

    const buffer = await useCase.execute({
      deckName: 'Under the cap',
      cards: twoCards,
      userId: 42,
      isPaying: false,
    });

    expect(buffer).toEqual(Buffer.from('apkg'));
    expect(CustomExporter).toHaveBeenCalledTimes(1);
    expect(repo.incrementCardUsage).toHaveBeenCalledWith(42, 2);
  });

  it('builds and records usage for a paying user already over the cap', async () => {
    const repo = buildRepo(500);
    const useCase = buildDeckUseCase(repo);

    const buffer = await useCase.execute({
      deckName: 'Paying over the cap',
      cards: twoCards,
      userId: 42,
      isPaying: true,
    });

    expect(buffer).toEqual(Buffer.from('apkg'));
    expect(repo.getCardUsage).not.toHaveBeenCalled();
    expect(repo.incrementCardUsage).toHaveBeenCalledWith(42, 2);
  });
});

describe('ChatDeckUseCase.execute for a throwaway-email account', () => {
  function flaggedRepo(cardsUsed: number): UsersRepository {
    return {
      getCardUsage: vi.fn().mockResolvedValue({
        cards_used: cardsUsed,
        month_started_at: new Date(),
        disposable_email: true,
      }),
      incrementCardUsage: vi.fn().mockResolvedValue(0),
    } as unknown as UsersRepository;
  }

  function cards(count: number): ChatDeckCard[] {
    return Array.from({ length: count }, (_, i) => ({
      front: `Question ${i + 1}`,
      back: `Answer ${i + 1}`,
    }));
  }

  beforeEach(() => {
    vi.clearAllMocks();
    (CustomExporter as unknown as Mock).mockImplementation(function () {
      return {
        configure: vi.fn(),
        save: vi.fn().mockResolvedValue(Buffer.from('apkg')),
      };
    });
  });

  it('refuses a deck over the per-deck cap and names the cap', async () => {
    await expect(
      buildDeckUseCase(flaggedRepo(30)).execute({
        userId: 42,
        isPaying: false,
        deckName: 'Big',
        cards: cards(22),
      })
    ).rejects.toMatchObject({ deck_cap: 21, limit: 100, cards_used: 30 });
  });

  it('makes a deck within the per-deck cap while the month has room', async () => {
    await expect(
      buildDeckUseCase(flaggedRepo(30)).execute({
        userId: 42,
        isPaying: false,
        deckName: 'Small',
        cards: cards(21),
      })
    ).resolves.toEqual(Buffer.from('apkg'));
  });

  it('refuses at the monthly limit once the month is used', async () => {
    await expect(
      buildDeckUseCase(flaggedRepo(100)).execute({
        userId: 42,
        isPaying: false,
        deckName: 'Small',
        cards: cards(5),
      })
    ).rejects.toMatchObject({ deck_cap: null, limit: 100, cards_used: 100 });
  });

  it('makes any size of deck for a flagged account that pays', async () => {
    const repo = flaggedRepo(100);

    await expect(
      buildDeckUseCase(repo).execute({
        userId: 42,
        isPaying: true,
        deckName: 'Big',
        cards: cards(60),
      })
    ).resolves.toEqual(Buffer.from('apkg'));
    expect(repo.getCardUsage).not.toHaveBeenCalled();
  });
});

describe('ChatDeckUseCase.execute on very long fields', () => {
  const FIELD_LENGTH = 200_000;

  function fill(unit: string, prefix = ''): string {
    return prefix + unit.repeat(Math.ceil(FIELD_LENGTH / unit.length));
  }

  async function exportedCards(
    cards: ChatDeckCard[],
    templateSlug: string | null = null,
    isPaying = true
  ) {
    await buildDeckUseCase().execute({
      ...OWNER,
      isPaying,
      deckName: 'Long',
      templateSlug,
      cards,
    });
    const configure = (CustomExporter as unknown as Mock).mock.results[0].value
      .configure as Mock;
    return configure.mock.calls[0][0][0].cards as {
      name: string;
      back: string;
    }[];
  }

  beforeEach(() => {
    vi.clearAllMocks();
    (CustomExporter as unknown as Mock).mockImplementation(function () {
      return {
        configure: vi.fn(),
        save: vi.fn().mockResolvedValue(Buffer.from('apkg')),
      };
    });
  });

  it.each([
    ['a paying user', true],
    ['a free user under the cap', false],
  ])(
    'formats fields packed with tag-like text in linear time for %s',
    async (_label, isPaying) => {
      const cards = await exportedCards(
        [
          { front: fill('<P>(x): '), back: fill('(/[', '<P>(/[') },
          { front: fill('<p x=', '<li x='), back: fill(' ') + fill('<p x=') },
          {
            front: fill('<P>(x): '),
            back: '',
            options: ['A', 'B', 'C', 'D'],
            correctIndex: 0,
            rationale: fill('<P>(x): '),
          },
        ],
        'basic-and-reversed',
        isPaying
      );
      expect(cards).toHaveLength(5);
      expect(cards[0].name).toBe('<p>(x): </p>'.repeat(FIELD_LENGTH / 8));
    },
    20_000
  );

  it('turns an unclosed cloze flood into a basic card in linear time', async () => {
    const front = '{{c1::'.repeat(166_667);
    const cards = await exportedCards([{ front, back: '' }], 'basic');
    expect(cards).toHaveLength(1);
    expect(cards[0].name).toBe(front);
    expect(cards[0].back).toBe('');
  }, 10_000);

  it.each([
    ['{{c1::a {{c2::b}} c', '[...] c', 'a {{c2::b'],
    ['{{c::x}} {{c1:y}} {{c12::z}}', '{{c::x}} {{c1:y}} [...]', 'z'],
    ['{{c1::a}}{{c2::b}} {{c3::open', '[...][...] {{c3::open', 'a, b'],
  ])('matches the cloze regex on %s', async (front, name, back) => {
    const [card] = await exportedCards([{ front, back: '' }], 'basic');
    expect(card).toMatchObject({ name, back });
  });

  it.each([
    [
      'a parameter list that ends inside the signature window',
      `<ul><li><P>(${'a'.repeat(494)}) => a</li></ul>`,
      `<ul><li>&lt;P&gt;(${'a'.repeat(494)}) =&gt; a</li></ul>`,
    ],
    [
      'a parameter list that ends past the signature window',
      `<ul><li><P>(${'a'.repeat(495)}) => a</li></ul>`,
      `<ul><li><p>(${'a'.repeat(495)}) =&gt; a</p></li></ul>`,
    ],
    [
      'a return type at the length limit',
      `<ul><li><P>(x: P): ${'P'.repeat(198)} => x</li></ul>`,
      `<ul><li>&lt;P&gt;(x: P): ${'P'.repeat(198)} =&gt; x</li></ul>`,
    ],
    [
      'a return type past the length limit',
      `<ul><li><P>(x: P): ${'P'.repeat(199)} => x</li></ul>`,
      `<ul><li><p>(x: P): ${'P'.repeat(199)} =&gt; x</p></li></ul>`,
    ],
    [
      'a regex default at the length limit',
      `<ul><li><P>(x: P, re = /[)]${'a'.repeat(96)}/) => x</li></ul>`,
      `<ul><li>&lt;P&gt;(x: P, re = /[)]${'a'.repeat(96)}/) =&gt; x</li></ul>`,
    ],
    [
      'a regex default past the length limit',
      `<ul><li><P>(x: P, re = /[)]${'a'.repeat(97)}/) => x</li></ul>`,
      `<ul><li><p>(x: P, re = /[)]${'a'.repeat(97)}/) =&gt; x</p></li></ul>`,
    ],
    [
      'a paragraph that opens a list item at the prefix limit',
      `<ul><li>${' '.repeat(196)}<p>One</li></ul>`,
      `<ul><li>${' '.repeat(196)}<p>One</p></li></ul>`,
    ],
    [
      'a paragraph that opens a list item past the prefix limit',
      `<ul><li>${' '.repeat(197)}<p>One</li></ul>`,
      `<ul><li>${' '.repeat(197)}&lt;p&gt;One</li></ul>`,
    ],
  ])('reads %s', async (_label, front, name) => {
    const [card] = await exportedCards([{ front, back: '' }]);
    expect(card.name).toBe(name);
  });
});
