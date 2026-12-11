import {
  DetailsSummaryPair,
  findDetailsSummaryPairs,
  indexOfSeparatorColon,
} from './scanMarkdownCardMarkers';

const MAX_RATIO = 6;
const GROWTH = 4;

function regexDetailsPairs(content: string): DetailsSummaryPair[] {
  const regex =
    /<details[^>]*>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi;
  const pairs: DetailsSummaryPair[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    pairs.push({ front: match[1], back: match[2] });
  }
  return pairs;
}

function regexSeparatorColon(line: string): number {
  let idx = line.indexOf('::');
  while (idx !== -1) {
    if (!/\{\{c\d+$/.test(line.slice(0, idx))) {
      return idx;
    }
    idx = line.indexOf('::', idx + 2);
  }
  return -1;
}

function seededInputs(
  pool: string[],
  count: number,
  maxTokens: number,
  seed: number
): string[] {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  return Array.from({ length: count }, () => {
    const tokens = 1 + Math.floor(next() * maxTokens);
    let input = '';
    for (let t = 0; t < tokens; t += 1) {
      input += pool[Math.floor(next() * pool.length)];
    }
    return input;
  });
}

const DETAILS_TOKENS = [
  '<details>',
  '<DETAILS open>',
  '<Details class="x">',
  '<details',
  '<detailsX>',
  '<summary>',
  '<SUMMARY>',
  '<summary >',
  '</summary>',
  '</SUMMARY>',
  '</details>',
  '</Details>',
  '<',
  '>',
  '/',
  ' ',
  '\n',
  '\r\n',
  '\t',
  ' ',
  '﻿',
  ' ',
  '​',
  'x',
  'details',
  'summary',
  '</DETAILS>',
  '</SuMmArY>',
  '<deTaiLs>',
  '<ſummary>',
  '</detaiıs>',
  '<detailsK>',
  'ſ',
  'K',
  'İ',
  '\u{1F600}',
];

const COLON_TOKENS = [
  '::',
  ':',
  '{{c1',
  '{{c',
  '{{C2',
  '{{',
  '{',
  'c',
  '1',
  '42',
  '١',
  'x',
  ' ',
  '}}',
  '{{c12',
  '{{c1::',
  '{{c0',
  '9',
  'ſ',
  '\u{1F600}',
];

type Charge = (cost: number) => void;

function chargeOn<T extends object>(
  target: T,
  method: keyof T & string,
  cost: (self: unknown, args: unknown[], result: unknown) => number,
  charge: Charge
): () => void {
  const original = target[method] as (...args: unknown[]) => unknown;
  Object.defineProperty(target, method, {
    configurable: true,
    writable: true,
    value: function (this: unknown, ...args: unknown[]) {
      const result = original.apply(this, args);
      charge(cost(this, args, result));
      return result;
    },
  });
  return () => {
    Object.defineProperty(target, method, {
      configurable: true,
      writable: true,
      value: original,
    });
  };
}

function scannedByIndexOf(
  self: unknown,
  args: unknown[],
  result: unknown
): number {
  const text = String(self);
  const needle = String(args[0]);
  const from = Math.max(Number(args[1] ?? 0) || 0, 0);
  const found = Number(result);
  return (found === -1 ? text.length - from : found - from) + needle.length;
}

function copiedBySlice(_self: unknown, _args: unknown[], result: unknown) {
  return String(result).length;
}

function worstCaseRegexScan(self: unknown, args: unknown[]): number {
  const regex = self as RegExp;
  const start = regex.global || regex.sticky ? regex.lastIndex : 0;
  const remaining = Math.max(String(args[0]).length - start, 0) + 1;
  return remaining * remaining;
}

function countScanWork(run: () => void): number {
  let work = 0;
  const charge: Charge = (cost) => {
    work += cost;
  };
  const restores = [
    chargeOn(String.prototype, 'indexOf', scannedByIndexOf, charge),
    chargeOn(String.prototype, 'slice', copiedBySlice, charge),
    chargeOn(String.prototype, 'charCodeAt', () => 1, charge),
    chargeOn(RegExp.prototype, 'exec', worstCaseRegexScan, charge),
  ];
  try {
    run();
  } finally {
    restores.reverse().forEach((restore) => restore());
  }
  return work;
}

function growth(
  build: (size: number) => string,
  scan: (input: string) => void
) {
  const small = build(250);
  const large = build(250 * GROWTH);
  return countScanWork(() => scan(large)) / countScanWork(() => scan(small));
}

describe('countScanWork', () => {
  it('charges indexOf the characters it scanned', () => {
    expect(countScanWork(() => 'abcdef'.indexOf('d'))).toBe(4);
  });

  it('charges a miss the rest of the string', () => {
    expect(countScanWork(() => 'abcdef'.indexOf('z', 2))).toBe(5);
  });

  it('charges slice the characters it copied', () => {
    expect(countScanWork(() => 'abcdef'.slice(1, 4))).toBe(3);
  });

  it('charges a regex test its worst case over the input', () => {
    expect(countScanWork(() => /z/.test('abc'))).toBe(16);
  });
});

describe('findDetailsSummaryPairs', () => {
  it.each([
    ['<details>\n<summary>Q</summary>\nA\n</details>'],
    ['<DETAILS open><SUMMARY>Q</SUMMARY>A</DETAILS>'],
    ['<details> ﻿\t<summary>Q</summary>A</details>'],
    ['<details>​<summary>Q</summary>A</details>'],
    ['<details><summary >Q</summary>A</details>'],
    ['<detailsX><summary>Q</summary>A</details>'],
    ['<details<details><summary>Q</summary>A</details>'],
    ['<details><summary>Q</summary>A</summary>B</details>C</details>'],
    [
      '<details><summary>Outer</summary><details><summary>In</summary>x</details>y</details>',
    ],
    ['<details><summary>open</summary>never closed'],
    ['<details no bracket <summary>Q</summary>A</details>'],
    [
      '<details><summary>a</summary>b</details><details><summary>c</summary>d</details>',
    ],
  ])('matches the original regex on %j', (input) => {
    expect(findDetailsSummaryPairs(input)).toEqual(regexDetailsPairs(input));
  });

  it('matches the original regex on 3,000 generated inputs', () => {
    const inputs = seededInputs(DETAILS_TOKENS, 3_000, 30, 20261210);
    const mismatches = inputs.filter(
      (input) =>
        JSON.stringify(findDetailsSummaryPairs(input)) !==
        JSON.stringify(regexDetailsPairs(input))
    );
    expect(mismatches).toEqual([]);
  });

  it.each([
    [
      'details closed after the summary but never at the end',
      (size: number) => '<details><summary>q</summary>a '.repeat(size),
    ],
    [
      'details whose summary never closes',
      (size: number) => '<details><summary>q '.repeat(size),
    ],
    [
      'details tags that never close their bracket',
      (size: number) => '<details '.repeat(size),
    ],
    [
      'details openings sharing one bracket before long whitespace',
      (size: number) => '<details'.repeat(size) + '>' + ' '.repeat(size * 9),
    ],
    [
      'details that all close',
      (size: number) => '<details><summary>q</summary>a</details>'.repeat(size),
    ],
  ])('grows linearly for %s', (_shape, build) => {
    expect(growth(build, findDetailsSummaryPairs)).toBeLessThan(MAX_RATIO);
  });
});

describe('indexOfSeparatorColon', () => {
  it.each([
    ['term :: definition', 5],
    ['{{c1::Paris}} is the capital', -1],
    ['{{c1::Paris}} :: France', 14],
    ['{{c12::x}}::y', 10],
    ['{{C1::x}}', 4],
    ['{{c::x}}', 3],
    ['{{c1a::x}}', 5],
    ['{{c١::x}}', 4],
    ['a:::b', 1],
    ['::start', 0],
    ['no separator', -1],
  ])('finds the separator in %j at %i', (line, expected) => {
    expect(indexOfSeparatorColon(line)).toBe(expected);
    expect(regexSeparatorColon(line)).toBe(expected);
  });

  it('matches the original regex on 5,000 generated lines', () => {
    const lines = seededInputs(COLON_TOKENS, 5_000, 30, 7);
    const mismatches = lines.filter(
      (line) => indexOfSeparatorColon(line) !== regexSeparatorColon(line)
    );
    expect(mismatches).toEqual([]);
  });

  it.each([
    [
      'cloze markers on one line',
      (size: number) => '{{c1::term}} '.repeat(size),
    ],
    [
      'cloze markers before a real separator',
      (size: number) => '{{c1::term}} '.repeat(size) + ':: back',
    ],
    ['long cloze numbers', (size: number) => '{{c123456789::x}}'.repeat(size)],
  ])('grows linearly for %s', (_shape, build) => {
    expect(growth(build, indexOfSeparatorColon)).toBeLessThan(MAX_RATIO);
  });
});
