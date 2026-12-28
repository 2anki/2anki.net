import {
  HtmlNestedTooDeeplyError,
  MAX_NESTING_LEVELS,
} from './htmlTooLargeToParse';

interface StartTag {
  name: string;
  selfClosing: boolean;
  end: number;
}

const WHITESPACE = ' \t\n\r\f';

function isSpace(character: string): boolean {
  return character !== '' && WHITESPACE.includes(character);
}

function endAfter(xml: string, terminator: string, from: number): number {
  const at = xml.indexOf(terminator, from);
  return at === -1 ? xml.length : at + terminator.length;
}

function endOfDeclaration(xml: string, open: number): number {
  if (xml.startsWith('<!--', open)) return endAfter(xml, '-->', open + 4);
  if (xml.startsWith('<![CDATA[', open)) return endAfter(xml, ']]>', open + 9);
  return endAfter(xml, '>', open + 2);
}

function skipSpaces(xml: string, from: number): number {
  let at = from;
  while (isSpace(xml.charAt(at))) at++;
  return at;
}

function endOfName(xml: string, from: number): number {
  let at = from;
  while (at < xml.length && !isSpace(xml[at]) && !'/>'.includes(xml[at])) at++;
  return at;
}

function endOfValue(xml: string, from: number): number {
  const quote = xml.charAt(from);
  if (quote === '"' || quote === "'") return endAfter(xml, quote, from + 1);
  let at = from;
  while (at < xml.length && !isSpace(xml[at]) && xml[at] !== '>') at++;
  return at;
}

function readStartTag(xml: string, open: number): StartTag | null {
  let at = endOfName(xml, open + 1);
  const name = xml.slice(open + 1, at);
  let selfClosing = false;
  while (at < xml.length) {
    const character = xml[at];
    if (character === '>') return { name, selfClosing, end: at + 1 };
    if (!isSpace(character)) selfClosing = character === '/';
    at = character === '=' ? endOfValue(xml, skipSpaces(xml, at + 1)) : at + 1;
  }
  return null;
}

class OpenTags {
  private readonly names: string[] = [];
  private readonly openCounts = new Map<string, number>();

  get level(): number {
    return this.names.length;
  }

  open(name: string): void {
    this.names.push(name);
    this.openCounts.set(name, this.countOf(name) + 1);
  }

  closeThrough(name: string): void {
    if (this.countOf(name) === 0) return;
    let closed: string | undefined;
    do {
      closed = this.names.pop();
      if (closed != null) this.openCounts.set(closed, this.countOf(closed) - 1);
    } while (closed != null && closed !== name);
  }

  private countOf(name: string): number {
    return this.openCounts.get(name) ?? 0;
  }
}

// Counts open tags the way cheerio's xmlMode parser opens and closes them,
// without building a tree. Stops one level past the limit.
export function deepestXmlLevel(xml: string): number {
  const openTags = new OpenTags();
  let deepest = 0;
  let at = xml.indexOf('<');
  while (at !== -1 && deepest <= MAX_NESTING_LEVELS) {
    const next = xml.charAt(at + 1);
    let end = at + 1;
    if (next === '!' || next === '?') {
      end = endOfDeclaration(xml, at);
    } else if (next === '/') {
      const nameStart = skipSpaces(xml, at + 2);
      const name = xml.slice(nameStart, endOfName(xml, nameStart));
      end = endAfter(xml, '>', nameStart);
      openTags.closeThrough(name);
    } else if (next !== '' && next !== '>' && !isSpace(next)) {
      const tag = readStartTag(xml, at);
      if (tag == null) return deepest;
      end = tag.end;
      deepest = Math.max(deepest, openTags.level + 1);
      if (!tag.selfClosing) openTags.open(tag.name);
    }
    at = xml.indexOf('<', end);
  }
  return deepest;
}

export function refuseXmlNestedTooDeeply(xml: string): void {
  if (deepestXmlLevel(xml) <= MAX_NESTING_LEVELS) return;
  console.info('[DeckParser] XML nested too deeply to convert, refused', {
    bytes: xml.length,
    thresholdLevels: MAX_NESTING_LEVELS,
  });
  throw new HtmlNestedTooDeeplyError();
}
