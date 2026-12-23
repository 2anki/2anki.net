// parse5's tokenizer grows every text token, tag name, attribute name and
// value, and comment one code point at a time. V8 copies a piece flat while
// it is shorter than 13 code units, then adds one rope cell for every code
// point appended after that, and a code point outside Latin-1 adds a string
// of its own to its cell. Which piece a character lands in depends on
// tokenizer state the tree builder sets, so this pass does not follow it. It
// reads an upper bound in one pass that allocates nothing: outside a comment
// or a quoted attribute value, parse5 never keeps whitespace and other
// characters in one piece, so a run ends only where the page turns between
// the two; a reference can decode to whitespace (&#9, &#32;, &Tab;,
// &NewLine;), so every numeric reference and those two named ones join the
// runs on both sides of them, and anything that could open a comment or a
// quoted value joins everything up to the sequence that would close it.
// Joining two pieces into one run never charges fewer cells than the two
// hold. A reference decodes to fewer code units than it is written in, so
// every written character is charged, and its ampersand is charged as wide,
// since it may decode outside Latin-1 (&#x80; to &#x9F; decode to
// Windows-1252 characters there). The one exception is a named reference
// that decodes to one Latin-1 character (&nbsp;, &lt;, &gt;, &amp;, &quot;,
// &apos;), charged as one narrow cell, but only outside anything that could
// keep it as written: a tag, a comment, a bogus comment, CDATA, or a raw text
// element from its start tag to the end tag that could close it. A NUL
// decodes to a replacement character, so it is charged as wide.

export interface LongRunTally {
  characters: number;
  wideCharacters: number;
}

export const LONG_RUN_LENGTH = 13;

export class GrowingRope {
  cells = 0;
  wideCells = 0;
  private units = 0;

  append(units: number, wide: boolean): void {
    this.units += units;
    if (this.units < LONG_RUN_LENGTH) return;
    this.cells++;
    if (wide) this.wideCells++;
  }

  get flatUnits(): number {
    return Math.min(this.units, LONG_RUN_LENGTH - 1);
  }

  reset(): void {
    this.cells = 0;
    this.wideCells = 0;
    this.units = 0;
  }
}

export function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

export function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

const NUL = 0;
const AMPERSAND = 38;
const TAB = 9;
const LINE_FEED = 10;
const FORM_FEED = 12;
const CARRIAGE_RETURN = 13;
const SPACE = 32;
const BANG = 33;
const DOUBLE_QUOTE = 34;
const SINGLE_QUOTE = 39;
const SLASH = 47;
const LESS_THAN = 60;
const EQUALS = 61;
const QUESTION_MARK = 63;
const LAST_ONE_BYTE_CHARACTER = 255;
const HASH = 35;
const SEMICOLON = 59;
const LOWER_X = 120;
const WHITESPACE_NAMED_REFERENCES = ['&Tab;', '&NewLine;'];
const LATIN1_NAMED_REFERENCES = new Set([
  'nbsp',
  'lt',
  'gt',
  'amp',
  'quot',
  'LT',
  'GT',
  'AMP',
  'QUOT',
]);
const LATIN1_NAMED_REFERENCES_NEEDING_SEMICOLON = new Set(['apos']);
const RAW_TEXT_ELEMENTS = [
  'script',
  'style',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
];
const SCRIPT_START = '<script';
const PLAINTEXT_START = '<plaintext';
const CDATA_START = '<![CDATA[';

function isHexDigit(code: number): boolean {
  const lower = code | 0x20;
  return (code >= 48 && code <= 57) || (lower >= 97 && lower <= 102);
}

function isWhitespace(code: number): boolean {
  return (
    code === SPACE ||
    code === LINE_FEED ||
    code === TAB ||
    code === FORM_FEED ||
    code === CARRIAGE_RETURN
  );
}

function isAsciiLetter(code: number): boolean {
  const lower = code | 0x20;
  return lower >= 97 && lower <= 122;
}

function isAsciiAlphanumeric(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57);
}

type MatchesAt = (html: string, search: string, at: number) => boolean;

const matchesExactly: MatchesAt = (html, search, at) =>
  html.startsWith(search, at);

function matchesIgnoringAsciiCase(
  html: string,
  lowerCaseSearch: string,
  at: number
): boolean {
  for (let offset = 0; offset < lowerCaseSearch.length; offset++) {
    const expected = lowerCaseSearch.charCodeAt(offset);
    const code = html.charCodeAt(at + offset);
    const foldsToExpected =
      isAsciiLetter(expected) && (code | 0x20) === expected;
    if (code !== expected && !foldsToExpected) return false;
  }
  return true;
}

class NextOccurrence {
  private found = -1;

  constructor(
    private readonly html: string,
    private readonly search: string,
    private readonly matchesAt: MatchesAt = matchesExactly
  ) {}

  endFrom(start: number): number {
    if (this.found < start) this.found = this.firstFrom(start);
    return Math.min(this.found + this.search.length, this.html.length);
  }

  private firstFrom(start: number): number {
    for (let at = start; at < this.html.length; at++) {
      if (this.matchesAt(this.html, this.search, at)) return at;
    }
    return this.html.length;
  }
}

class LongRunBound {
  readonly tally: LongRunTally = { characters: 0, wideCharacters: 0 };

  private readonly commentEnd: NextOccurrence;
  private readonly bangCommentEnd: NextOccurrence;
  private readonly tagEnd: NextOccurrence;
  private readonly doubleQuote: NextOccurrence;
  private readonly singleQuote: NextOccurrence;
  private readonly literalTagEnd: NextOccurrence;
  private readonly tagEndAfterQuotedValue: NextOccurrence;
  private readonly cdataEnd: NextOccurrence;
  private readonly scriptEndAfterComment: NextOccurrence;
  private readonly rawTextEnds: Map<string, NextOccurrence>;

  private coveredUntil = 0;
  private literalUntil = 0;
  private scriptUntil = 0;
  private readonly run = new GrowingRope();
  private runAmpersands = 0;

  constructor(private readonly html: string) {
    this.commentEnd = new NextOccurrence(html, '-->');
    this.bangCommentEnd = new NextOccurrence(html, '--!>');
    this.tagEnd = new NextOccurrence(html, '>');
    this.doubleQuote = new NextOccurrence(html, '"');
    this.singleQuote = new NextOccurrence(html, "'");
    this.literalTagEnd = new NextOccurrence(html, '>');
    this.tagEndAfterQuotedValue = new NextOccurrence(html, '>');
    this.cdataEnd = new NextOccurrence(html, ']]>');
    this.scriptEndAfterComment = new NextOccurrence(
      html,
      '</script',
      matchesIgnoringAsciiCase
    );
    this.rawTextEnds = new Map(
      RAW_TEXT_ELEMENTS.map((name) => [
        `<${name}`,
        new NextOccurrence(html, `</${name}`, matchesIgnoringAsciiCase),
      ])
    );
  }

  scan(): LongRunTally {
    let previousSplits = false;
    let previousWhitespace = false;
    for (let index = 0; index < this.html.length; index++) {
      const code = this.html.charCodeAt(index);
      this.coverWhatOpensAt(index, code);
      const splits = index >= this.coveredUntil;
      const whitespace = isWhitespace(code);
      if (splits && previousSplits && whitespace !== previousWhitespace) {
        this.endRun();
      }
      const decodedReferenceLength =
        code === AMPERSAND && index >= this.literalUntil
          ? this.latin1NamedReferenceLengthAt(index)
          : 0;
      if (decodedReferenceLength > 0) {
        this.run.append(1, false);
        index += decodedReferenceLength - 1;
      } else if (
        isHighSurrogate(code) &&
        isLowSurrogate(this.html.charCodeAt(index + 1))
      ) {
        this.run.append(2, true);
        index++;
      } else {
        this.run.append(1, code > LAST_ONE_BYTE_CHARACTER || code === NUL);
        if (code === AMPERSAND) this.runAmpersands++;
      }
      previousSplits = splits;
      previousWhitespace = whitespace;
    }
    this.endRun();
    return this.tally;
  }

  private endRun(): void {
    if (this.run.cells > 0) {
      this.tally.characters += this.run.cells;
      this.tally.wideCharacters += this.run.wideCells + this.runAmpersands;
    }
    this.run.reset();
    this.runAmpersands = 0;
  }

  private latin1NamedReferenceLengthAt(index: number): number {
    if (isAsciiLetter(this.html.charCodeAt(index + 1))) {
      for (const name of LATIN1_NAMED_REFERENCES) {
        if (this.html.startsWith(name, index + 1)) {
          return this.writtenReferenceLength(index, name, true);
        }
      }
      for (const name of LATIN1_NAMED_REFERENCES_NEEDING_SEMICOLON) {
        if (this.html.startsWith(name, index + 1)) {
          return this.writtenReferenceLength(index, name, false);
        }
      }
    }
    return 0;
  }

  private writtenReferenceLength(
    index: number,
    name: string,
    decodesWithoutSemicolon: boolean
  ): number {
    const afterName = index + 1 + name.length;
    const next = this.html.charCodeAt(afterName);
    if (next === SEMICOLON) return afterName + 1 - index;
    const decodedEverywhere =
      decodesWithoutSemicolon && !isAsciiAlphanumeric(next) && next !== EQUALS;
    return decodedEverywhere ? afterName - index : 0;
  }

  private cover(until: number): void {
    if (until > this.coveredUntil) this.coveredUntil = until;
  }

  private keepLiteral(until: number): void {
    if (until > this.literalUntil) this.literalUntil = until;
  }

  private coverWhatOpensAt(index: number, code: number): void {
    if (code === LESS_THAN) {
      this.coverMarkupAt(index);
      this.keepMarkupLiteralAt(index);
    } else if (code === EQUALS) {
      this.coverQuotedValueAfter(index);
    } else if (code === AMPERSAND) {
      this.coverReferenceAt(index);
    }
  }

  private keepMarkupLiteralAt(index: number): void {
    const next = this.html.charCodeAt(index + 1);
    if (
      !isAsciiLetter(next) &&
      next !== SLASH &&
      next !== BANG &&
      next !== QUESTION_MARK
    ) {
      return;
    }
    this.keepLiteral(this.literalTagEnd.endFrom(index + 1));
    if (this.html.startsWith('<!--', index)) {
      this.keepCommentLiteral(index);
    } else if (this.html.startsWith(CDATA_START, index)) {
      this.keepLiteral(this.cdataEnd.endFrom(index + CDATA_START.length));
    } else if (isAsciiLetter(next)) {
      this.keepRawTextLiteral(index);
    }
  }

  private keepCommentLiteral(index: number): void {
    const commentClose = Math.min(
      this.commentEnd.endFrom(index + 4),
      this.bangCommentEnd.endFrom(index + 4)
    );
    this.keepLiteral(commentClose);
    if (index < this.scriptUntil) {
      this.scriptUntil = Math.max(
        this.scriptUntil,
        this.scriptEndAfterComment.endFrom(commentClose)
      );
      this.keepLiteral(this.scriptUntil);
    }
  }

  private keepRawTextLiteral(index: number): void {
    if (matchesIgnoringAsciiCase(this.html, PLAINTEXT_START, index)) {
      this.keepLiteral(this.html.length);
      return;
    }
    for (const [startTag, end] of this.rawTextEnds) {
      if (matchesIgnoringAsciiCase(this.html, startTag, index)) {
        const closedAt = end.endFrom(index + startTag.length);
        this.keepLiteral(closedAt);
        if (startTag === SCRIPT_START) {
          this.scriptUntil = Math.max(this.scriptUntil, closedAt);
        }
        return;
      }
    }
  }

  private coverReferenceAt(index: number): void {
    if (this.html.charCodeAt(index + 1) === HASH) {
      this.cover(this.numericReferenceEnd(index + 2));
      return;
    }
    for (const reference of WHITESPACE_NAMED_REFERENCES) {
      if (this.html.startsWith(reference, index)) {
        this.cover(index + reference.length);
        return;
      }
    }
  }

  private numericReferenceEnd(afterHash: number): number {
    let at = afterHash;
    const marker = this.html.charCodeAt(at) | 0x20;
    if (marker === LOWER_X) at++;
    while (at < this.html.length && isHexDigit(this.html.charCodeAt(at))) {
      at++;
    }
    if (this.html.charCodeAt(at) === SEMICOLON) at++;
    return at;
  }

  private coverMarkupAt(index: number): void {
    const next = this.html.charCodeAt(index + 1);
    if (this.html.startsWith('<!--', index)) {
      this.cover(
        Math.min(
          this.commentEnd.endFrom(index + 4),
          this.bangCommentEnd.endFrom(index + 4)
        )
      );
    } else if (
      next === BANG ||
      next === QUESTION_MARK ||
      (next === SLASH && !isAsciiLetter(this.html.charCodeAt(index + 2)))
    ) {
      this.cover(this.tagEnd.endFrom(index + 2));
    }
  }

  private coverQuotedValueAfter(index: number): void {
    let at = index + 1;
    while (at < this.html.length && isWhitespace(this.html.charCodeAt(at))) {
      at++;
    }
    const quote = this.html.charCodeAt(at);
    let valueEnd: number;
    if (quote === DOUBLE_QUOTE) {
      valueEnd = this.doubleQuote.endFrom(at + 1);
    } else if (quote === SINGLE_QUOTE) {
      valueEnd = this.singleQuote.endFrom(at + 1);
    } else {
      return;
    }
    this.cover(valueEnd);
    if (index < this.literalUntil) {
      this.keepLiteral(this.tagEndAfterQuotedValue.endFrom(valueEnd));
    }
  }
}

export function tallyTokenizerLongRuns(html: string): LongRunTally {
  return new LongRunBound(html).scan();
}
