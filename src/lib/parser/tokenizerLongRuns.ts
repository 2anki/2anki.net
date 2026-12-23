// parse5's tokenizer grows every text token, tag name, attribute name and
// value, and comment one character at a time, so V8 holds each piece of 13
// characters or more as a rope of one cell per character until the tree is
// built. Which of those a character lands in depends on tokenizer state the
// tree builder sets, so this pass does not follow it. It reads an upper bound
// in one pass that allocates nothing: outside a comment or a quoted attribute
// value, parse5 never keeps whitespace and other characters in one piece, so
// a run ends only where the page turns between the two; anything that could
// open a comment or a quoted value joins everything up to the sequence that
// would close it. A reference decodes to fewer characters than it is written
// in, and a NUL decodes to a replacement character outside Latin-1, so every
// written character is charged and a NUL is charged as wide.

export interface LongRunTally {
  characters: number;
  wideCharacters: number;
}

export const LONG_RUN_LENGTH = 13;

const NUL = 0;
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

class NextOccurrence {
  private found = -1;

  constructor(
    private readonly html: string,
    private readonly search: string
  ) {}

  endFrom(start: number): number {
    if (this.found < start) this.found = this.firstFrom(start);
    return Math.min(this.found + this.search.length, this.html.length);
  }

  private firstFrom(start: number): number {
    for (let at = start; at < this.html.length; at++) {
      if (this.html.startsWith(this.search, at)) return at;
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

  private coveredUntil = 0;
  private runLength = 0;
  private runWide = 0;

  constructor(private readonly html: string) {
    this.commentEnd = new NextOccurrence(html, '-->');
    this.bangCommentEnd = new NextOccurrence(html, '--!>');
    this.tagEnd = new NextOccurrence(html, '>');
    this.doubleQuote = new NextOccurrence(html, '"');
    this.singleQuote = new NextOccurrence(html, "'");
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
      this.runLength++;
      if (code > LAST_ONE_BYTE_CHARACTER || code === NUL) this.runWide++;
      previousSplits = splits;
      previousWhitespace = whitespace;
    }
    this.endRun();
    return this.tally;
  }

  private endRun(): void {
    if (this.runLength >= LONG_RUN_LENGTH) {
      this.tally.characters += this.runLength;
      this.tally.wideCharacters += this.runWide;
    }
    this.runLength = 0;
    this.runWide = 0;
  }

  private cover(until: number): void {
    if (until > this.coveredUntil) this.coveredUntil = until;
  }

  private coverWhatOpensAt(index: number, code: number): void {
    if (code === LESS_THAN) {
      this.coverMarkupAt(index);
    } else if (code === EQUALS) {
      this.coverQuotedValueAfter(index);
    }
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
    if (quote === DOUBLE_QUOTE) {
      this.cover(this.doubleQuote.endFrom(at + 1));
    } else if (quote === SINGLE_QUOTE) {
      this.cover(this.singleQuote.endFrom(at + 1));
    }
  }
}

export function tallyTokenizerLongRuns(html: string): LongRunTally {
  return new LongRunBound(html).scan();
}
