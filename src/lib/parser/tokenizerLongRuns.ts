// parse5's tokenizer grows every text token, tag name, attribute name and
// value, and comment one character at a time, so V8 holds each piece of 13
// characters or more as a rope of one cell per character until the tree is
// built. This scan follows the tokenizer's own boundaries without allocating:
// a character reference or a less-than that opens no tag stays inside its
// text token, a comment ends only at its closing sequence, a quoted attribute
// value only at its quote, and the text of script, style, title, textarea and
// the other raw-text elements only at their own end tag.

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
const HASH = 35;
const AMPERSAND = 38;
const SINGLE_QUOTE = 39;
const HYPHEN = 45;
const SLASH = 47;
const SEMICOLON = 59;
const LESS_THAN = 60;
const EQUALS = 61;
const GREATER_THAN = 62;
const QUESTION_MARK = 63;
const LAST_ONE_BYTE_CHARACTER = 255;
const REPLACEMENT_CHARACTER = 0xfffd;
const LAST_CODE_POINT = 0x10ffff;
const LONGEST_REFERENCE_NAME = 32;
const LONGEST_NUMERIC_REFERENCE = 10;

const TEXT_GROUP = 0;
const WHITESPACE_GROUP = 1;
const NUL_GROUP = 2;
const STRING_GROUP = 3;

const NARROW_REFERENCES = new Map<string, number>([
  ['amp', AMPERSAND],
  ['lt', LESS_THAN],
  ['gt', GREATER_THAN],
  ['quot', DOUBLE_QUOTE],
  ['apos', SINGLE_QUOTE],
  ['nbsp', 160],
  ['Tab', TAB],
  ['NewLine', LINE_FEED],
]);
const WIDE_REFERENCE = 0x2192;

const RAW_TEXT_ELEMENTS = [
  'style',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
];
const REFERENCE_DECODING_ELEMENTS = ['title', 'textarea'];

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

function groupOf(code: number): number {
  if (isWhitespace(code)) return WHITESPACE_GROUP;
  return code === NUL ? NUL_GROUP : TEXT_GROUP;
}

function endsATagName(code: number): boolean {
  return isWhitespace(code) || code === SLASH || code === GREATER_THAN;
}

class TokenizerRunScanner {
  readonly tally: LongRunTally = { characters: 0, wideCharacters: 0 };

  private index = 0;
  private pieceLength = 0;
  private pieceWide = 0;
  private pieceGroup = STRING_GROUP;

  constructor(private readonly html: string) {}

  scan(): LongRunTally {
    this.scanData();
    this.endPiece();
    return this.tally;
  }

  private code(at: number): number {
    return this.html.charCodeAt(at);
  }

  private get atEnd(): boolean {
    return this.index >= this.html.length;
  }

  private endPiece(): void {
    if (this.pieceLength >= LONG_RUN_LENGTH) {
      this.tally.characters += this.pieceLength;
      this.tally.wideCharacters += this.pieceWide;
    }
    this.pieceLength = 0;
    this.pieceWide = 0;
  }

  private addCharacter(code: number, group: number): void {
    if (group !== this.pieceGroup) {
      this.endPiece();
      this.pieceGroup = group;
    }
    this.pieceLength++;
    if (code > LAST_ONE_BYTE_CHARACTER) this.pieceWide++;
  }

  private addTextCharacter(code: number): void {
    this.addCharacter(code, groupOf(code));
  }

  private addStringCharacter(code: number): void {
    this.addCharacter(code, STRING_GROUP);
  }

  private startString(): void {
    this.endPiece();
    this.pieceGroup = STRING_GROUP;
  }

  private nameMatchesAt(at: number, name: string): boolean {
    if (at + name.length > this.html.length) return false;
    for (let offset = 0; offset < name.length; offset++) {
      if ((this.code(at + offset) | 0x20) !== name.charCodeAt(offset)) {
        return false;
      }
    }
    return true;
  }

  private isTagNamed(at: number, name: string): boolean {
    return (
      this.nameMatchesAt(at, name) &&
      at + name.length < this.html.length &&
      endsATagName(this.code(at + name.length))
    );
  }

  private isEndTagAt(at: number, name: string): boolean {
    return (
      this.code(at) === LESS_THAN &&
      this.code(at + 1) === SLASH &&
      this.isTagNamed(at + 2, name)
    );
  }

  private readNumericReference(): number | null {
    const hex = (this.code(this.index + 2) | 0x20) === 120;
    let at = this.index + (hex ? 3 : 2);
    const digitsStart = at;
    let value = 0;
    while (at - digitsStart < LONGEST_NUMERIC_REFERENCE) {
      const digit = Number.parseInt(this.html.charAt(at), hex ? 16 : 10);
      if (Number.isNaN(digit)) break;
      value = value * (hex ? 16 : 10) + digit;
      at++;
    }
    if (at === digitsStart) return null;
    this.index = this.code(at) === SEMICOLON ? at + 1 : at;
    return value === 0 || value > LAST_CODE_POINT
      ? REPLACEMENT_CHARACTER
      : value;
  }

  private readNamedReference(): number | null {
    const nameStart = this.index + 1;
    let at = nameStart;
    while (
      at - nameStart < LONGEST_REFERENCE_NAME &&
      isAsciiAlphanumeric(this.code(at))
    ) {
      at++;
    }
    if (at === nameStart || this.code(at) !== SEMICOLON) return null;
    this.index = at + 1;
    return (
      NARROW_REFERENCES.get(this.html.slice(nameStart, at)) ?? WIDE_REFERENCE
    );
  }

  private readReference(): number | null {
    return this.code(this.index + 1) === HASH
      ? this.readNumericReference()
      : this.readNamedReference();
  }

  private addTextReference(): void {
    const decoded = this.readReference();
    if (decoded === null) {
      this.addTextCharacter(AMPERSAND);
      this.index++;
    } else {
      this.addTextCharacter(decoded);
    }
  }

  private addStringReference(): void {
    const decoded = this.readReference();
    if (decoded === null) {
      this.addStringCharacter(AMPERSAND);
      this.index++;
    } else {
      this.addStringCharacter(decoded);
    }
  }

  private scanData(): void {
    while (!this.atEnd) {
      const code = this.code(this.index);
      if (code === LESS_THAN) {
        this.scanLessThan();
      } else if (code === AMPERSAND) {
        this.addTextReference();
      } else {
        this.addTextCharacter(code);
        this.index++;
      }
    }
  }

  private scanLessThan(): void {
    const next = this.code(this.index + 1);
    if (isAsciiLetter(next)) {
      this.index++;
      this.scanStartTag();
    } else if (next === SLASH) {
      this.scanEndTagOpen();
    } else if (next === BANG) {
      this.scanMarkupDeclaration();
    } else if (next === QUESTION_MARK) {
      this.index++;
      this.scanBogusComment();
    } else {
      this.addTextCharacter(LESS_THAN);
      this.index++;
    }
  }

  private scanEndTagOpen(): void {
    const next = this.code(this.index + 2);
    if (isAsciiLetter(next)) {
      this.index += 2;
      this.scanTag();
    } else if (next === GREATER_THAN) {
      this.index += 3;
    } else {
      this.index += 2;
      this.scanBogusComment();
    }
  }

  private scanStartTag(): void {
    const nameStart = this.index;
    this.scanTag();
    if (this.nameMatchesWhole(nameStart, 'script')) {
      this.scanScriptData();
    } else if (this.nameMatchesWhole(nameStart, 'plaintext')) {
      this.scanPlaintext();
    } else {
      this.scanRawTextOf(nameStart);
    }
  }

  private scanRawTextOf(nameStart: number): void {
    for (const name of RAW_TEXT_ELEMENTS) {
      if (this.nameMatchesWhole(nameStart, name)) {
        this.scanRawText(name, false);
        return;
      }
    }
    for (const name of REFERENCE_DECODING_ELEMENTS) {
      if (this.nameMatchesWhole(nameStart, name)) {
        this.scanRawText(name, true);
        return;
      }
    }
  }

  private nameMatchesWhole(nameStart: number, name: string): boolean {
    return (
      this.nameMatchesAt(nameStart, name) &&
      endsATagName(this.code(nameStart + name.length))
    );
  }

  private scanTag(): void {
    this.startString();
    while (!this.atEnd && !endsATagName(this.code(this.index))) {
      this.addStringCharacter(this.code(this.index));
      this.index++;
    }
    this.endPiece();
    while (!this.atEnd) {
      const code = this.code(this.index);
      if (code === GREATER_THAN) {
        this.index++;
        return;
      }
      if (isWhitespace(code) || code === SLASH) {
        this.index++;
      } else {
        this.scanAttribute();
      }
    }
  }

  private skipWhitespace(): void {
    while (!this.atEnd && isWhitespace(this.code(this.index))) this.index++;
  }

  private scanAttribute(): void {
    this.startString();
    this.addStringCharacter(this.code(this.index));
    this.index++;
    while (!this.atEnd) {
      const code = this.code(this.index);
      if (endsATagName(code) || code === EQUALS) break;
      this.addStringCharacter(code);
      this.index++;
    }
    this.endPiece();
    this.skipWhitespace();
    if (this.code(this.index) !== EQUALS) return;
    this.index++;
    this.skipWhitespace();
    this.scanAttributeValue();
  }

  private scanAttributeValue(): void {
    const opening = this.code(this.index);
    if (opening === GREATER_THAN) return;
    const quoted = opening === DOUBLE_QUOTE || opening === SINGLE_QUOTE;
    if (quoted) this.index++;
    this.startString();
    while (!this.atEnd) {
      const code = this.code(this.index);
      if (quoted && code === opening) {
        this.index++;
        break;
      }
      if (!quoted && (isWhitespace(code) || code === GREATER_THAN)) break;
      if (code === AMPERSAND) {
        this.addStringReference();
      } else {
        this.addStringCharacter(code);
        this.index++;
      }
    }
    this.endPiece();
  }

  private scanMarkupDeclaration(): void {
    if (this.html.startsWith('<!--', this.index)) {
      this.index += 4;
      this.scanComment();
    } else if (this.html.startsWith('<![CDATA[', this.index)) {
      this.index += 9;
      this.scanCdata();
    } else {
      this.index += 2;
      this.scanBogusComment();
    }
  }

  private scanComment(): void {
    this.startString();
    if (this.code(this.index) === GREATER_THAN) {
      this.index++;
      return;
    }
    if (this.html.startsWith('->', this.index)) {
      this.index += 2;
      return;
    }
    while (!this.atEnd) {
      if (this.html.startsWith('-->', this.index)) {
        this.index += 3;
        break;
      }
      if (this.html.startsWith('--!>', this.index)) {
        this.index += 4;
        break;
      }
      this.addStringCharacter(this.code(this.index));
      this.index++;
    }
    this.endPiece();
  }

  private scanBogusComment(): void {
    this.startString();
    while (!this.atEnd) {
      const code = this.code(this.index);
      this.index++;
      if (code === GREATER_THAN) break;
      this.addStringCharacter(code);
    }
    this.endPiece();
  }

  private scanCdata(): void {
    this.endPiece();
    while (!this.atEnd) {
      if (this.html.startsWith(']]>', this.index)) {
        this.index += 3;
        break;
      }
      this.addTextCharacter(this.code(this.index));
      this.index++;
    }
    this.endPiece();
  }

  private scanRawText(name: string, decodesReferences: boolean): void {
    this.endPiece();
    while (!this.atEnd) {
      if (this.isEndTagAt(this.index, name)) {
        this.endPiece();
        this.index += 2;
        this.scanTag();
        return;
      }
      const code = this.code(this.index);
      if (decodesReferences && code === AMPERSAND) {
        this.addTextReference();
      } else {
        this.addTextCharacter(code);
        this.index++;
      }
    }
  }

  private scanPlaintext(): void {
    this.endPiece();
    while (!this.atEnd) {
      this.addTextCharacter(this.code(this.index));
      this.index++;
    }
  }

  private scanScriptData(): void {
    this.endPiece();
    let escaped = false;
    let doubleEscaped = false;
    while (!this.atEnd) {
      const at = this.index;
      const code = this.code(at);
      if (code === LESS_THAN) {
        if (!doubleEscaped && this.isEndTagAt(at, 'script')) {
          this.endPiece();
          this.index += 2;
          this.scanTag();
          return;
        }
        if (!escaped && this.html.startsWith('<!--', at)) {
          escaped = true;
        } else if (escaped && !doubleEscaped) {
          doubleEscaped = this.isTagNamed(at + 1, 'script');
        } else if (doubleEscaped && this.isEndTagAt(at, 'script')) {
          doubleEscaped = false;
        }
      } else if (
        code === HYPHEN &&
        escaped &&
        this.html.startsWith('-->', at)
      ) {
        escaped = false;
        doubleEscaped = false;
      }
      this.addTextCharacter(code);
      this.index++;
    }
  }
}

export function tallyTokenizerLongRuns(html: string): LongRunTally {
  return new TokenizerRunScanner(html).scan();
}
