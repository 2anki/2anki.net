const TAB = 9;
const LINE_FEED = 10;
const FORM_FEED = 12;
const CARRIAGE_RETURN = 13;
const SPACE = 32;
const EXCLAMATION_MARK = 33;
const DOUBLE_QUOTE = 34;
const SINGLE_QUOTE = 39;
const DASH = 45;
const SLASH = 47;
const EQUALS = 61;
const GREATER_THAN = 62;
const QUESTION_MARK = 63;

const CDATA_START = '[CDATA[';

type TagEnd = 'open' | 'self-closing' | 'unfinished';

function isWhitespace(code: number): boolean {
  return (
    code === SPACE ||
    code === LINE_FEED ||
    code === TAB ||
    code === FORM_FEED ||
    code === CARRIAGE_RETURN
  );
}

function endsTagName(code: number): boolean {
  return code === SLASH || code === GREATER_THAN || isWhitespace(code);
}

function endsAttributeName(code: number): boolean {
  return code === EQUALS || endsTagName(code);
}

function endsUnquoted(code: number): boolean {
  return code === GREATER_THAN || isWhitespace(code);
}

class OpenElements {
  private readonly names: string[] = [];
  private readonly timesOpen = new Map<string, number>();

  get level(): number {
    return this.names.length;
  }

  open(name: string): void {
    this.names.push(name);
    this.timesOpen.set(name, (this.timesOpen.get(name) ?? 0) + 1);
  }

  closeThrough(name: string): void {
    if (!this.timesOpen.has(name)) return;
    let closed: string | undefined;
    do {
      closed = this.names.pop();
      if (closed != null) this.forget(closed);
    } while (closed != null && closed !== name);
  }

  private forget(name: string): void {
    const remaining = (this.timesOpen.get(name) ?? 0) - 1;
    if (remaining > 0) this.timesOpen.set(name, remaining);
    else this.timesOpen.delete(name);
  }
}

class XmlLevelReader {
  private position = 0;
  private deepest = 0;
  private readonly elements = new OpenElements();

  constructor(
    private readonly xml: string,
    private readonly limit: number
  ) {}

  read(): number {
    while (this.deepest <= this.limit && this.skipPast('<')) {
      this.readMarkup();
    }
    return this.deepest;
  }

  private readMarkup(): void {
    const code = this.current();
    if (code === EXCLAMATION_MARK) {
      this.position++;
      this.skipDeclaration();
    } else if (code === QUESTION_MARK) {
      this.skipPast('>');
    } else if (code === SLASH) {
      this.position++;
      this.readClosingTag();
    } else if (!endsTagName(code)) {
      this.readOpeningTag();
    }
  }

  private skipDeclaration(): void {
    if (this.xml.startsWith(CDATA_START, this.position)) {
      this.position += CDATA_START.length;
      this.skipPast(']]>');
    } else if (this.xml.startsWith('--', this.position)) {
      this.skipPast('-->');
    } else {
      this.position += this.unreadDeclarationCharacters();
      this.skipPast('>');
    }
  }

  // The parser never looks for the end of a declaration in its first
  // character, nor in the one after a single dash.
  private unreadDeclarationCharacters(): number {
    return this.current() === DASH ? 2 : 1;
  }

  private readClosingTag(): void {
    this.skipWhitespace();
    const start = this.position;
    if (!endsTagName(this.current())) {
      this.skipUntil(endsUnquoted);
      this.elements.closeThrough(this.xml.slice(start, this.position));
    }
    this.skipPast('>');
  }

  private readOpeningTag(): void {
    const start = this.position;
    this.skipUntil(endsTagName);
    const nameEnd = this.position;
    const end = this.skipAttributes();
    if (end === 'unfinished') return;
    this.deepest = Math.max(this.deepest, this.elements.level + 1);
    if (end === 'open') this.elements.open(this.xml.slice(start, nameEnd));
  }

  private skipAttributes(): TagEnd {
    while (this.position < this.xml.length) {
      this.skipWhitespace();
      const code = this.current();
      if (code === GREATER_THAN) {
        this.position++;
        return 'open';
      }
      if (code === SLASH) {
        this.position++;
        this.skipWhitespace();
        if (this.current() === GREATER_THAN) {
          this.position++;
          return 'self-closing';
        }
      } else {
        this.skipAttribute();
      }
    }
    return 'unfinished';
  }

  private skipAttribute(): void {
    this.position++;
    this.skipUntil(endsAttributeName);
    this.skipWhitespace();
    if (this.current() !== EQUALS) return;
    this.position++;
    this.skipWhitespace();
    const code = this.current();
    if (code === DOUBLE_QUOTE || code === SINGLE_QUOTE) {
      this.position++;
      this.skipPast(code === DOUBLE_QUOTE ? '"' : "'");
    } else {
      this.skipUntil(endsUnquoted);
    }
  }

  private current(): number {
    return this.xml.charCodeAt(this.position);
  }

  private skipWhitespace(): void {
    while (isWhitespace(this.current())) this.position++;
  }

  private skipUntil(ends: (code: number) => boolean): void {
    while (this.position < this.xml.length && !ends(this.current())) {
      this.position++;
    }
  }

  private skipPast(text: string): boolean {
    const found = this.xml.indexOf(text, this.position);
    this.position = found === -1 ? this.xml.length : found + text.length;
    return found !== -1;
  }
}

// Follows the XML mode of the htmlparser2 that cheerio reads with, character
// for character. Stops at the first element past the limit, so the result is
// at most one more than it.
export function deepestXmlLevel(xml: string, limit: number): number {
  return new XmlLevelReader(xml, limit).read();
}
