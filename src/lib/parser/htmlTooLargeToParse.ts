// Fitted to the heap cheerio.load held for 22 synthetic pages (Node 22, a
// 4 GB heap, two full GCs before and after). The estimate is within 3% of
// held heap on Notion toggle and table pages (0.98 to 1.03), over it on
// styled lines (1.21), and at least 0.94 of it on crafted ones (bare and
// nested tags, one long word, long attribute values, CJK, comments, ten
// attributes a tag).
// Under the 1 GB conversion child, single-toggle and table pages that held
// up to 925 MB converted and ones that held 982 MB or more ran out of heap,
// so a page whose estimate passes 960 MB is refused up front. A page the
// estimate misses still stops at the child heap, which reports the same
// split-it message.
export const HEAP_BYTES_PER_ELEMENT = 790;
export const HEAP_BYTES_PER_TEXT_NODE = 70;
export const HEAP_BYTES_PER_ATTRIBUTE = 70;
export const HEAP_BYTES_PER_SHORT_RUN_CHARACTER = 7;
export const HEAP_BYTES_PER_SHORT_RUN = 24;
export const HEAP_BYTES_PER_LONG_RUN_CHARACTER = 30;
export const HEAP_BYTES_PER_WIDE_LONG_RUN_CHARACTER = 28;
export const HEAP_BYTES_PER_TAG_BYTE = 2;
// A reopened or cloned formatting element copies every attribute into three
// fresh dictionaries (attribs and the two namespace maps). 20 bold tags of 1
// to 301 attributes, reopened 20,000 and 40,000 times: two attributes a copy
// cost nothing past HEAP_BYTES_PER_ELEMENT, and each one past those held at
// most 220 bytes a copy, just past a dictionary doubling.
export const HEAP_BYTES_PER_COPIED_ATTRIBUTE = 240;
export const ATTRIBUTES_A_COPY_HOLDS_FREE = 2;
export const MAX_PARSE_HEAP_BYTES = 960_000_000;
export const MAX_PARSABLE_ELEMENTS = 900_000;
export const LONG_RUN_LENGTH = 13;

const HTML_TOO_LARGE_TO_PARSE = 'HtmlTooLargeToParseError';

export class HtmlTooLargeToParseError extends Error {
  constructor() {
    super(
      `html_too_large_to_parse: over ${MAX_PARSE_HEAP_BYTES} bytes of estimated parse heap or ${MAX_PARSABLE_ELEMENTS} elements`
    );
    this.name = HTML_TOO_LARGE_TO_PARSE;
  }
}

// The worker serialises errors down to { message, name }, so the parent
// matches the refusal by name.
export function isHtmlTooLargeToParseError(err: unknown): err is Error {
  return err instanceof Error && err.name === HTML_TOO_LARGE_TO_PARSE;
}

export interface MarkupTally {
  elements: number;
  textNodes: number;
  attributes: number;
  shortRunCharacters: number;
  shortRuns: number;
  longRunCharacters: number;
  wideLongRunCharacters: number;
  tagBytes: number;
  copiedAttributes: number;
}

export function heapBytesOf(tally: MarkupTally): number {
  return (
    tally.elements * HEAP_BYTES_PER_ELEMENT +
    tally.textNodes * HEAP_BYTES_PER_TEXT_NODE +
    tally.attributes * HEAP_BYTES_PER_ATTRIBUTE +
    tally.shortRunCharacters * HEAP_BYTES_PER_SHORT_RUN_CHARACTER +
    tally.shortRuns * HEAP_BYTES_PER_SHORT_RUN +
    tally.longRunCharacters * HEAP_BYTES_PER_LONG_RUN_CHARACTER +
    tally.wideLongRunCharacters * HEAP_BYTES_PER_WIDE_LONG_RUN_CHARACTER +
    tally.tagBytes * HEAP_BYTES_PER_TAG_BYTE +
    tally.copiedAttributes * HEAP_BYTES_PER_COPIED_ATTRIBUTE
  );
}

function isOverTheLimit(tally: MarkupTally): boolean {
  return (
    tally.elements > MAX_PARSABLE_ELEMENTS ||
    heapBytesOf(tally) > MAX_PARSE_HEAP_BYTES
  );
}

const TAB = 9;
const LINE_FEED = 10;
const FORM_FEED = 12;
const CARRIAGE_RETURN = 13;
const SPACE = 32;
const EXCLAMATION_MARK = 33;
const DOUBLE_QUOTE = 34;
const SINGLE_QUOTE = 39;
const SLASH = 47;
const EQUALS = 61;
const GREATER_THAN = 62;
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
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

// parse5 grows text, comments, tag names and attribute names and values one
// character at a time. V8 copies a piece shorter than 13 characters flat but
// keeps a longer one as a rope of one cell per character, and a character
// outside Latin-1 adds a string of its own to each cell.
function tallyPiece(
  html: string,
  from: number,
  to: number,
  tally: MarkupTally
): number {
  const length = to - from;
  if (length < LONG_RUN_LENGTH) return 0;
  tally.longRunCharacters += length;
  for (let index = from; index < to; index++) {
    if (html.charCodeAt(index) > LAST_ONE_BYTE_CHARACTER) {
      tally.wideLongRunCharacters++;
    }
  }
  return length;
}

const enum TagState {
  Name,
  BeforeAttributeName,
  AttributeName,
  AfterAttributeName,
  BeforeAttributeValue,
  UnquotedValue,
  AfterQuotedValue,
}

function isPieceState(state: TagState): boolean {
  return (
    state === TagState.Name ||
    state === TagState.AttributeName ||
    state === TagState.UnquotedValue
  );
}

function nextTagState(state: TagState, code: number): TagState {
  switch (state) {
    case TagState.Name:
      return isWhitespace(code) || code === SLASH
        ? TagState.BeforeAttributeName
        : state;
    case TagState.UnquotedValue:
      return isWhitespace(code) ? TagState.BeforeAttributeName : state;
    case TagState.BeforeAttributeName:
      return isWhitespace(code) || code === SLASH
        ? state
        : TagState.AttributeName;
    case TagState.AttributeName:
    case TagState.AfterAttributeName:
      if (code === EQUALS) return TagState.BeforeAttributeValue;
      if (code === SLASH) return TagState.BeforeAttributeName;
      if (isWhitespace(code)) return TagState.AfterAttributeName;
      return TagState.AttributeName;
    case TagState.BeforeAttributeValue:
      return isWhitespace(code) ? state : TagState.UnquotedValue;
    case TagState.AfterQuotedValue:
      return isWhitespace(code) || code === SLASH
        ? TagState.BeforeAttributeName
        : TagState.AttributeName;
  }
}

// Follows the tag states of the HTML tokenizer parse5 implements, so a '>'
// inside a quoted attribute value does not end the tag here either. Returns
// the index of the last character of the tag.
function tallyTag(
  html: string,
  tagStart: number,
  nameStart: number,
  tally: MarkupTally
): number {
  let state = TagState.Name;
  let pieceStart = nameStart;
  let longPieceBytes = 0;
  let index = nameStart;
  for (; index < html.length; index++) {
    const code = html.charCodeAt(index);
    if (code === GREATER_THAN) break;
    if (
      state === TagState.BeforeAttributeValue &&
      (code === DOUBLE_QUOTE || code === SINGLE_QUOTE)
    ) {
      const closingQuote = html.indexOf(html[index], index + 1);
      const valueEnd = closingQuote === -1 ? html.length : closingQuote;
      longPieceBytes += tallyPiece(html, index + 1, valueEnd, tally);
      index = valueEnd;
      state = TagState.AfterQuotedValue;
      continue;
    }
    const next = nextTagState(state, code);
    if (next !== state) {
      if (isPieceState(state)) {
        longPieceBytes += tallyPiece(html, pieceStart, index, tally);
      }
      if (isPieceState(next)) pieceStart = index;
      if (next === TagState.AttributeName) tally.attributes++;
      state = next;
    }
  }
  if (isPieceState(state)) {
    longPieceBytes += tallyPiece(html, pieceStart, index, tally);
  }
  const tagEnd = Math.min(index, html.length - 1);
  tally.tagBytes += tagEnd - tagStart - longPieceBytes;
  return tagEnd;
}

const COMMENT_OPEN = '<!--';

function endOfComment(html: string, dataStart: number): number {
  if (html.charCodeAt(dataStart) === GREATER_THAN) return dataStart;
  if (html.startsWith('->', dataStart)) return dataStart + 1;
  for (
    let dashes = html.indexOf('--', dataStart);
    dashes !== -1;
    dashes = html.indexOf('--', dashes + 1)
  ) {
    if (html.charCodeAt(dashes + 2) === GREATER_THAN) return dashes + 2;
    if (html.startsWith('!>', dashes + 2)) return dashes + 3;
  }
  return html.length - 1;
}

function endOfDeclaration(html: string, from: number): number {
  const end = html.indexOf('>', from);
  return end === -1 ? html.length - 1 : end;
}

function tallyComment(
  html: string,
  tagStart: number,
  tagEnd: number,
  tally: MarkupTally
): number {
  tally.textNodes++;
  if (tallyPiece(html, tagStart, tagEnd, tally) === 0) {
    tally.tagBytes += tagEnd - tagStart;
  }
  return tagEnd;
}

const LESS_THAN = '<';
const LESS_THAN_CODE = 60;

// Inside a script, style or textarea parse5 does not read comments or quoted
// values, so a stretch read here as one can hold tags parse5 builds. Each
// '<' and letter in it is charged as an element.
function tallyTagOpeningsWithin(
  html: string,
  from: number,
  to: number,
  tally: MarkupTally
): void {
  for (
    let index = html.indexOf(LESS_THAN, from);
    index !== -1 && index < to;
    index = html.indexOf(LESS_THAN, index + 1)
  ) {
    if (isAsciiLetter(html.charCodeAt(index + 1))) tally.elements++;
  }
}

function tallyMarkupKind(
  html: string,
  tagStart: number,
  tally: MarkupTally
): number | null {
  const next = html.charCodeAt(tagStart + 1);
  if (isAsciiLetter(next)) {
    tally.elements++;
    return tallyTag(html, tagStart, tagStart + 1, tally);
  }
  if (next === SLASH) {
    const afterSlash = html.charCodeAt(tagStart + 2);
    if (isAsciiLetter(afterSlash)) {
      return tallyTag(html, tagStart, tagStart + 2, tally);
    }
    if (Number.isNaN(afterSlash)) return null;
    const end = endOfDeclaration(html, tagStart + 2);
    return tallyComment(html, tagStart, end, tally);
  }
  if (next === EXCLAMATION_MARK && html.startsWith(COMMENT_OPEN, tagStart)) {
    const end = endOfComment(html, tagStart + COMMENT_OPEN.length);
    return tallyComment(html, tagStart, end, tally);
  }
  if (next === EXCLAMATION_MARK || next === QUESTION_MARK) {
    const end = endOfDeclaration(html, tagStart + 2);
    return tallyComment(html, tagStart, end, tally);
  }
  return null;
}

// Tallies the markup that starts at this '<' and returns the index of its
// last character, or returns null when parse5 reads the '<' as text.
function tallyMarkup(
  html: string,
  tagStart: number,
  tally: MarkupTally
): number | null {
  const tagEnd = tallyMarkupKind(html, tagStart, tally);
  if (tagEnd !== null) {
    tallyTagOpeningsWithin(html, tagStart + 1, tagEnd, tally);
  }
  return tagEnd;
}

// parse5 starts a new text token where text turns to whitespace or back.
function tallyText(
  html: string,
  from: number,
  to: number,
  tally: MarkupTally
): void {
  if (from >= to) return;
  tally.textNodes++;
  let runStart = from;
  let runIsWhitespace = isWhitespace(html.charCodeAt(from));
  for (let index = from + 1; index <= to; index++) {
    const whitespace = index < to && isWhitespace(html.charCodeAt(index));
    if (index === to || whitespace !== runIsWhitespace) {
      if (tallyPiece(html, runStart, index, tally) === 0) {
        tally.shortRuns++;
        tally.shortRunCharacters += index - runStart;
      }
      runStart = index;
      runIsWhitespace = whitespace;
    }
  }
}

const FORMATTING_ELEMENTS = new Set([
  'a',
  'b',
  'big',
  'code',
  'em',
  'font',
  'i',
  'nobr',
  's',
  'small',
  'strike',
  'strong',
  'tt',
  'u',
]);
const PHRASING_ELEMENTS_THAT_CLOSE_NOTHING = new Set([
  'abbr',
  'br',
  'cite',
  'img',
  'input',
  'kbd',
  'label',
  'mark',
  'q',
  'samp',
  'span',
  'sub',
  'sup',
  'time',
  'var',
  'wbr',
]);
const LONGEST_LISTED_NAME = 14;

function endsTagName(code: number): boolean {
  return (
    Number.isNaN(code) ||
    isWhitespace(code) ||
    code === SLASH ||
    code === GREATER_THAN
  );
}

function tagNameAt(html: string, nameStart: number): string {
  let nameEnd = nameStart;
  while (
    nameEnd - nameStart <= LONGEST_LISTED_NAME &&
    !endsTagName(html.charCodeAt(nameEnd))
  ) {
    nameEnd++;
  }
  return html.slice(nameStart, nameEnd).toLowerCase();
}

const CLOSES_AN_OPEN_PARAGRAPH = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'center',
  'dd',
  'details',
  'dialog',
  'dir',
  'div',
  'dl',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'li',
  'listing',
  'main',
  'menu',
  'nav',
  'ol',
  'p',
  'plaintext',
  'pre',
  'search',
  'section',
  'summary',
  'table',
  'ul',
  'xmp',
]);
const CLOSES_AN_OPEN_ONE_OF_ITS_KIND = new Set([
  'button',
  'dd',
  'li',
  'optgroup',
  'option',
  'table',
  'td',
  'tr',
]);
const SAME_KIND = new Map([
  ['dt', 'dd'],
  ['th', 'td'],
  ['thead', 'tbody'],
  ['tfoot', 'tbody'],
]);
const TABLE_PARTS = ['tbody', 'tr', 'td'];
const STARTS_TABLE_STRUCTURE = new Set([
  'caption',
  'col',
  'colgroup',
  'table',
  'tbody',
  'td',
  'tr',
]);

function blockKindOf(name: string): string {
  return SAME_KIND.get(name) ?? name;
}

const IDENTICAL_FORMATTING_ELEMENTS_KEPT = 3;
const CLOSES_ITS_OWN_KIND = new Set(['a', 'nobr']);

const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'col',
  'embed',
  'hr',
  'keygen',
  'link',
  'meta',
  'param',
  'source',
  'track',
]);
const CLONED_BETWEEN_PER_ADOPTION = 3;
const MAX_ADOPTION_ROUNDS = 8;
const ELEMENTS_PER_IRREGULARITY = 2;
const BUILT_WHEN_CLOSED_UNOPENED = new Set(['br', 'p']);

interface StartedBlock {
  onStack: number;
  evictionsBefore: number;
  order: number;
}

interface OpenFormattingElement {
  tag: string;
  attributes: number;
  openBefore: number;
  blocksBefore: number;
  reopeningsBefore: number;
}

// parse5 reopens every formatting element a closed block left open before the
// next text or tag, so a page that opens many once and then repeats short
// paragraphs builds far more elements than it has tags. It keeps at most three
// identical ones open to reopen, and an a or nobr closes the one before it.
// Closing a formatting element across a block that is still open runs the
// adoption agency, which clones it and up to three formatting elements opened
// inside it. A cell or row with no row or section open gets implied ones.
// Tags that differ only in case or spacing count as different, which
// over-counts. Every place parse5 repairs markup (a reopening, a misnested or
// stray end tag, an implied table part, formatting placed straight into a
// table) is charged two more elements: well-formed Notion pages have none,
// and on 32,000 random misnested shapes repeated 150 times this left parse5
// at most 0.12 elements a byte above the estimate. A crafted page that still
// slips past stops at the child heap.
class FormattingReopenings {
  private open = 0;
  private toReopen = 0;
  private blocks = 0;
  private blocksStarted = 0;
  private reopenings = 0;
  private onStackWhenLastReopened = 0;
  private blocksWhenLastReopened = 0;
  private readonly openByTag = new Map<string, number>();
  private readonly openByName = new Map<string, OpenFormattingElement[]>();
  private evictions = 0;
  private readonly startedByKind = new Map<string, StartedBlock[]>();
  private readonly openDrops: { order: number; open: number }[] = [];
  private openAttributes = 0;
  private mostAttributesOnOne = 0;

  // The reopened elements are some of the open ones, so their attributes are
  // at most all the open ones carry and at most the most any one has, times
  // how many are reopened.
  private attributesOnLastOpen(count: number): number {
    return Math.min(count * this.mostAttributesOnOne, this.openAttributes);
  }

  chargeBefore(tally: MarkupTally): void {
    if (this.toReopen === 0) return;
    tally.elements += this.toReopen + ELEMENTS_PER_IRREGULARITY;
    tally.copiedAttributes += this.attributesOnLastOpen(this.toReopen);
    this.reopenings++;
    this.onStackWhenLastReopened = this.open - this.toReopen;
    this.blocksWhenLastReopened = this.blocks;
    this.toReopen = 0;
  }

  markup(
    html: string,
    tagStart: number,
    tagEnd: number,
    attributes: number,
    tally: MarkupTally
  ): void {
    const next = html.charCodeAt(tagStart + 1);
    if (isAsciiLetter(next)) {
      const name = tagNameAt(html, tagStart + 1);
      const formatting = FORMATTING_ELEMENTS.has(name);
      if (formatting || PHRASING_ELEMENTS_THAT_CLOSE_NOTHING.has(name)) {
        if (this.isFosterParented())
          tally.elements += ELEMENTS_PER_IRREGULARITY;
      }
      if (formatting) {
        this.opened(name, html.slice(tagStart, tagEnd + 1), attributes, tally);
      } else if (PHRASING_ELEMENTS_THAT_CLOSE_NOTHING.has(name)) {
        this.chargeBefore(tally);
      } else {
        this.blockStarted(blockKindOf(name), tally);
      }
      return;
    }
    if (next !== SLASH || !isAsciiLetter(html.charCodeAt(tagStart + 2))) return;
    const name = tagNameAt(html, tagStart + 2);
    if (FORMATTING_ELEMENTS.has(name)) {
      this.closed(name, tally);
    } else if (!PHRASING_ELEMENTS_THAT_CLOSE_NOTHING.has(name)) {
      const kind = blockKindOf(name);
      const openWhenStarted = this.blockClosed(kind);
      if (openWhenStarted === undefined) {
        tally.elements += ELEMENTS_PER_IRREGULARITY;
        if (BUILT_WHEN_CLOSED_UNOPENED.has(kind)) tally.elements++;
      }
      this.toReopen = Math.max(0, this.open - (openWhenStarted ?? 0));
    }
  }

  private blockStarted(kind: string, tally: MarkupTally): void {
    if (kind === 'form' && this.isOpen('form')) return;
    if (CLOSES_AN_OPEN_PARAGRAPH.has(kind)) this.implicitlyClosed('p');
    if (kind === 'tbody') this.implicitlyClosed('td');
    if (kind === 'tbody') this.implicitlyClosed('tr');
    if (kind === 'tr') this.implicitlyClosed('td');
    if (CLOSES_AN_OPEN_ONE_OF_ITS_KIND.has(kind)) this.implicitlyClosed(kind);
    if (
      !CLOSES_AN_OPEN_PARAGRAPH.has(kind) &&
      !STARTS_TABLE_STRUCTURE.has(kind)
    ) {
      this.chargeBefore(tally);
    }
    if (VOID_ELEMENTS.has(kind)) return;
    if (this.isOpen('table')) this.startImpliedTableParts(kind, tally);
    this.pushStarted(kind);
  }

  private startImpliedTableParts(kind: string, tally: MarkupTally): void {
    const needsRow = kind === 'td' && !this.isOpen('tr');
    const needsBody = (needsRow || kind === 'tr') && !this.isOpen('tbody');
    if (needsBody || needsRow) tally.elements += ELEMENTS_PER_IRREGULARITY;
    if (needsBody) {
      tally.elements++;
      this.pushStarted('tbody');
    }
    if (needsRow) {
      tally.elements++;
      this.pushStarted('tr');
    }
  }

  private isFosterParented(): boolean {
    return (
      this.isOpen('table') && !this.isOpen('td') && !this.isOpen('caption')
    );
  }

  hasOpen(name: string): boolean {
    return (
      PHRASING_ELEMENTS_THAT_CLOSE_NOTHING.has(name) ||
      this.isFormattingOpen(name) ||
      this.isOpen(blockKindOf(name))
    );
  }

  private isOpen(kind: string): boolean {
    return (this.startedByKind.get(kind)?.length ?? 0) > 0;
  }

  private pushStarted(kind: string): void {
    const started = this.startedByKind.get(kind) ?? [];
    started.push({
      onStack: this.open - this.toReopen,
      evictionsBefore: this.evictions,
      order: this.blocksStarted++,
    });
    this.startedByKind.set(kind, started);
    this.blocks++;
  }

  private blockClosed(kind: string): number | undefined {
    const block = this.startedByKind.get(kind)?.pop();
    if (block === undefined) return undefined;
    this.blocks--;
    if (kind === 'table') this.closeTablePartsAfter(block.order);
    const evictedSince = this.evictions - block.evictionsBefore;
    const lowestSince = this.lowestOpenSince(block.order);
    return Math.max(0, Math.min(block.onStack - evictedSince, lowestSince));
  }

  private lowestOpenSince(order: number): number {
    let low = 0;
    let high = this.openDrops.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.openDrops[middle].order <= order) low = middle + 1;
      else high = middle;
    }
    return this.openDrops[low]?.open ?? Number.POSITIVE_INFINITY;
  }

  private recordOpenDrop(): void {
    while (
      this.openDrops.length > 0 &&
      this.openDrops[this.openDrops.length - 1].open >= this.open
    ) {
      this.openDrops.pop();
    }
    this.openDrops.push({ order: this.blocksStarted, open: this.open });
  }

  private closeTablePartsAfter(tableOrder: number): void {
    for (const part of TABLE_PARTS) {
      const started = this.startedByKind.get(part) ?? [];
      while (
        started.length > 0 &&
        started[started.length - 1].order > tableOrder
      ) {
        started.pop();
        this.blocks--;
      }
    }
  }

  private implicitlyClosed(kind: string): void {
    const openWhenStarted = this.blockClosed(kind);
    if (openWhenStarted === undefined) return;
    this.toReopen = Math.max(this.toReopen, this.open - openWhenStarted);
  }

  private opened(
    name: string,
    tag: string,
    attributes: number,
    tally: MarkupTally
  ): void {
    if (CLOSES_ITS_OWN_KIND.has(name) && this.isFormattingOpen(name)) {
      tally.elements += ELEMENTS_PER_IRREGULARITY;
      this.closed(name, tally);
    }
    this.chargeBefore(tally);
    const elements = this.openByName.get(name) ?? [];
    const chargedAttributes = Math.max(
      0,
      attributes - ATTRIBUTES_A_COPY_HOLDS_FREE
    );
    elements.push({
      tag,
      attributes: chargedAttributes,
      openBefore: this.open,
      blocksBefore: this.blocks,
      reopeningsBefore: this.reopenings,
    });
    this.openByName.set(name, elements);
    this.mostAttributesOnOne = Math.max(
      this.mostAttributesOnOne,
      chargedAttributes
    );
    this.countOpen(tag, chargedAttributes, 1);
  }

  private isFormattingOpen(name: string): boolean {
    return (this.openByName.get(name)?.length ?? 0) > 0;
  }

  private closed(name: string, tally: MarkupTally): void {
    const element = this.openByName.get(name)?.pop();
    if (element === undefined) {
      tally.elements += ELEMENTS_PER_IRREGULARITY;
      return;
    }
    this.countOpen(element.tag, element.attributes, -1);
    const reopenedSince = this.reopenings > element.reopeningsBefore;
    const openBefore = reopenedSince
      ? Math.min(element.openBefore, this.onStackWhenLastReopened)
      : element.openBefore;
    const blocksBefore = reopenedSince
      ? Math.min(element.blocksBefore, this.blocksWhenLastReopened)
      : element.blocksBefore;
    const openedInside = Math.max(0, this.open - openBefore);
    const crossesBlocks = this.blocks > blocksBefore;
    if (openedInside > 0 || crossesBlocks) {
      tally.elements += ELEMENTS_PER_IRREGULARITY;
    }
    if (!crossesBlocks) {
      this.toReopen = Math.max(this.toReopen, openedInside);
      return;
    }
    const adoptionRounds = Math.min(
      this.blocks - blocksBefore,
      MAX_ADOPTION_ROUNDS
    );
    const clonedBetween = Math.min(openedInside, CLONED_BETWEEN_PER_ADOPTION);
    tally.elements += adoptionRounds * (1 + clonedBetween);
    tally.copiedAttributes +=
      adoptionRounds *
      (element.attributes + this.attributesOnLastOpen(clonedBetween));
    this.toReopen = Math.max(this.toReopen, this.open);
  }

  private countOpen(tag: string, attributes: number, change: number): void {
    const before = this.openByTag.get(tag) ?? 0;
    const after = before + change;
    this.openByTag.set(tag, after);
    if (after > IDENTICAL_FORMATTING_ELEMENTS_KEPT && change > 0) {
      this.evictions++;
    }
    const keptChange =
      Math.min(after, IDENTICAL_FORMATTING_ELEMENTS_KEPT) -
      Math.min(before, IDENTICAL_FORMATTING_ELEMENTS_KEPT);
    this.open += keptChange;
    this.openAttributes += keptChange * attributes;
    if (change < 0) this.recordOpenDrop();
  }
}

const RAW_TEXT_ELEMENTS = new Set([
  'iframe',
  'noembed',
  'noframes',
  'noscript',
  'plaintext',
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
]);
const FOREIGN_ROOTS = new Set(['math', 'svg']);
const HTML_INTEGRATION_POINTS = new Map([
  ['svg', new Set(['desc', 'foreignobject', 'title'])],
  ['math', new Set(['mi', 'mn', 'mo', 'ms', 'mtext'])],
]);
const BREAKS_OUT_OF_FOREIGN_CONTENT = new Set([
  'b',
  'big',
  'blockquote',
  'body',
  'br',
  'center',
  'code',
  'dd',
  'div',
  'dl',
  'dt',
  'em',
  'embed',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'head',
  'hr',
  'i',
  'img',
  'li',
  'listing',
  'menu',
  'meta',
  'nobr',
  'ol',
  'p',
  'pre',
  'ruby',
  's',
  'small',
  'span',
  'strike',
  'strong',
  'sub',
  'sup',
  'table',
  'tt',
  'u',
  'ul',
  'var',
]);
const FONT_ATTRIBUTE_THAT_BREAKS_OUT = /[\s/](?:color|face|size)[\s/=>]/i;
const HTML_ANNOTATION =
  /[\s/]encoding\s*=\s*["']?(?:text\/html|application\/xhtml\+xml)/i;
const END_TAG_OPEN = '</';

function isEndTagOf(html: string, at: number, name: string): boolean {
  const nameStart = at + END_TAG_OPEN.length;
  return (
    html.startsWith(END_TAG_OPEN, at) &&
    html.slice(nameStart, nameStart + name.length).toLowerCase() === name &&
    endsTagName(html.charCodeAt(nameStart + name.length)) &&
    !Number.isNaN(html.charCodeAt(nameStart + name.length))
  );
}

function isStartTagOf(html: string, at: number, name: string): boolean {
  const nameStart = at + 1;
  const after = html.charCodeAt(nameStart + name.length);
  return (
    html.slice(nameStart, nameStart + name.length).toLowerCase() === name &&
    !Number.isNaN(after) &&
    endsTagName(after)
  );
}

function endOfPlainRawText(html: string, from: number, name: string): number {
  for (
    let index = html.indexOf(END_TAG_OPEN, from);
    index !== -1;
    index = html.indexOf(END_TAG_OPEN, index + 1)
  ) {
    if (isEndTagOf(html, index, name)) return index;
  }
  return html.length;
}

const enum ScriptState {
  Data,
  Escaped,
  DoubleEscaped,
}

// A script ends at its first end tag, except inside '<!--' where a nested
// '<script' hides end tags until '-->' or the next '</script'.
function endOfScript(html: string, from: number): number {
  let state = ScriptState.Data;
  let index = from;
  while (index < html.length) {
    if (state === ScriptState.Data) {
      const lessThan = html.indexOf(LESS_THAN, index);
      if (lessThan === -1) return html.length;
      if (html.startsWith(COMMENT_OPEN, lessThan)) {
        state = ScriptState.Escaped;
        index = lessThan + 2;
        continue;
      }
      if (isEndTagOf(html, lessThan, 'script')) return lessThan;
      index = lessThan + 1;
      continue;
    }
    if (html.startsWith('-->', index)) {
      state = ScriptState.Data;
      index += 3;
      continue;
    }
    if (html.charCodeAt(index) === LESS_THAN_CODE) {
      if (isEndTagOf(html, index, 'script')) {
        if (state === ScriptState.Escaped) return index;
        state = ScriptState.Escaped;
      } else if (
        state === ScriptState.Escaped &&
        isStartTagOf(html, index, 'script')
      ) {
        state = ScriptState.DoubleEscaped;
      }
    }
    index++;
  }
  return html.length;
}

function endOfRawText(html: string, from: number, name: string): number {
  if (name === 'plaintext') return html.length;
  if (name === 'script') return endOfScript(html, from);
  return endOfPlainRawText(html, from, name);
}

function nextTagAt(html: string, from: number): number {
  for (
    let index = html.indexOf(LESS_THAN, from);
    index !== -1;
    index = html.indexOf(LESS_THAN, index + 1)
  ) {
    const next = html.charCodeAt(index + 1);
    if (isAsciiLetter(next)) return index;
    if (next === SLASH && isAsciiLetter(html.charCodeAt(index + 2))) {
      return index;
    }
  }
  return html.length;
}

// Reads an element as raw text only when no tag comes before its end tag.
// The search stops at the next tag, so a page of unclosed openers is read
// once, not once an opener.
function endOfTaglessRawText(
  html: string,
  from: number,
  name: string
): number | null {
  const nextTag = nextTagAt(html, from);
  if (nextTag === html.length) return html.length;
  if (name === 'plaintext') return null;
  return isEndTagOf(html, nextTag, name) ? nextTag : null;
}

class ForeignElements {
  private readonly names: string[] = [];
  private readonly positionsByName = new Map<string, number[]>();

  constructor(readonly root: string) {
    this.push(root);
  }

  push(name: string): void {
    const positions = this.positionsByName.get(name) ?? [];
    positions.push(this.names.length);
    this.positionsByName.set(name, positions);
    this.names.push(name);
  }

  // Returns how many elements stay open, or null when none has this name.
  closeTo(name: string): number | null {
    const positions = this.positionsByName.get(name) ?? [];
    const position = positions[positions.length - 1];
    if (position === undefined) return null;
    while (this.names.length > position) {
      const closed = this.names.pop() ?? '';
      this.positionsByName.get(closed)?.pop();
    }
    return position;
  }
}

type ForeignScope = { foreign: ForeignElements } | { integrationPoint: string };

interface OpenHtmlElements {
  hasOpen(name: string): boolean;
}

const CLOSES_A_SELECT = new Set(['input', 'keygen', 'select', 'textarea']);
const CLOSES_A_SELECT_IN_A_TABLE = new Set([
  'caption',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
]);

// parse5 reads script, style, title, textarea and the rest as raw text up to
// their end tag, except inside svg or math, where they are ordinary elements
// and a comment or quote in them hides what follows, and inside a select,
// which ignores all of them but script. This follows when parse5 is inside
// svg, math or a select closely enough for well-formed pages; where it cannot
// tell, an element holding no tags is read as raw text, which charges at
// least what parse5 builds either way.
class RawTextContext {
  private readonly scopes: ForeignScope[] = [];
  private select: { inTable: boolean } | null = null;

  constructor(private readonly openHtml: OpenHtmlElements) {}

  endTagBefore(html: string, tagStart: number): void {
    if (
      html.charCodeAt(tagStart + 1) === SLASH &&
      isAsciiLetter(html.charCodeAt(tagStart + 2))
    ) {
      this.endTag(tagNameAt(html, tagStart + 2));
    }
  }

  rawTextEndAfter(
    html: string,
    tagStart: number,
    tagEnd: number
  ): number | null {
    if (!isAsciiLetter(html.charCodeAt(tagStart + 1))) return null;
    return this.startTag(html, tagStart, tagEnd);
  }

  private foreignElements(): ForeignElements | null {
    const top = this.scopes[this.scopes.length - 1];
    return top !== undefined && 'foreign' in top ? top.foreign : null;
  }

  private startTag(
    html: string,
    tagStart: number,
    tagEnd: number
  ): number | null {
    const name = tagNameAt(html, tagStart + 1);
    const selfClosing = html.charCodeAt(tagEnd - 1) === SLASH;
    if (
      this.foreignElements() !== null &&
      this.breaksOut(name, html, tagStart, tagEnd)
    ) {
      this.leaveForeignContent();
    }
    const foreign = this.foreignElements();
    if (foreign !== null) {
      return this.foreignStartTag(
        foreign,
        name,
        selfClosing,
        html,
        tagStart,
        tagEnd
      );
    }
    if (this.select !== null) {
      this.selectStartTag(name);
      if (name === 'select') return null;
      if (this.select !== null && name !== 'script') return null;
    }
    if (name === 'select') {
      this.select = { inTable: this.openHtml.hasOpen('table') };
      return null;
    }
    if (FOREIGN_ROOTS.has(name)) {
      if (!selfClosing)
        this.scopes.push({ foreign: new ForeignElements(name) });
      return null;
    }
    if (!RAW_TEXT_ELEMENTS.has(name)) return null;
    return endOfRawText(html, tagEnd + 1, name);
  }

  private foreignStartTag(
    foreign: ForeignElements,
    name: string,
    selfClosing: boolean,
    html: string,
    tagStart: number,
    tagEnd: number
  ): number | null {
    if (selfClosing) return null;
    if (
      this.opensIntegrationPoint(foreign.root, name, html, tagStart, tagEnd)
    ) {
      this.scopes.push({ integrationPoint: name });
      return null;
    }
    if (FOREIGN_ROOTS.has(name)) {
      this.scopes.push({ foreign: new ForeignElements(name) });
      return null;
    }
    foreign.push(name);
    if (!RAW_TEXT_ELEMENTS.has(name)) return null;
    return endOfTaglessRawText(html, tagEnd + 1, name);
  }

  private selectStartTag(name: string): void {
    if (
      CLOSES_A_SELECT.has(name) ||
      (this.select?.inTable === true && CLOSES_A_SELECT_IN_A_TABLE.has(name))
    ) {
      this.select = null;
    }
  }

  private breaksOut(
    name: string,
    html: string,
    tagStart: number,
    tagEnd: number
  ): boolean {
    if (BREAKS_OUT_OF_FOREIGN_CONTENT.has(name)) return true;
    return (
      name === 'font' &&
      FONT_ATTRIBUTE_THAT_BREAKS_OUT.test(html.slice(tagStart, tagEnd + 1))
    );
  }

  private opensIntegrationPoint(
    root: string,
    name: string,
    html: string,
    tagStart: number,
    tagEnd: number
  ): boolean {
    if (HTML_INTEGRATION_POINTS.get(root)?.has(name)) return true;
    return (
      root === 'math' &&
      name === 'annotation-xml' &&
      HTML_ANNOTATION.test(html.slice(tagStart, tagEnd + 1))
    );
  }

  private leaveForeignContent(): void {
    while (this.foreignElements() !== null) this.scopes.pop();
  }

  // An end tag in svg or math closes the nearest svg or math element of its
  // name. With none open, parse5 hands it to the HTML rules, which close an
  // open HTML element of that name and everything inside it.
  private endTag(name: string): void {
    const top = this.scopes[this.scopes.length - 1];
    if (top === undefined) {
      this.selectEndTag(name);
      return;
    }
    if ('integrationPoint' in top) {
      if (top.integrationPoint === name) this.scopes.pop();
      return;
    }
    if (name === 'p' || name === 'br') {
      this.leaveForeignContent();
      return;
    }
    const stillOpen = top.foreign.closeTo(name);
    if (stillOpen === 0) {
      this.scopes.pop();
    } else if (stillOpen === null && this.openHtml.hasOpen(name)) {
      this.leaveForeignContent();
    }
  }

  private selectEndTag(name: string): void {
    if (
      name === 'select' ||
      (this.select?.inTable === true && CLOSES_A_SELECT_IN_A_TABLE.has(name))
    ) {
      this.select = null;
    }
  }
}

function tallyRawText(
  html: string,
  from: number,
  to: number,
  tally: MarkupTally
): void {
  tallyText(html, from, to, tally);
  tallyTagOpeningsWithin(html, from, to, tally);
}

export function tallyMarkupUpToLimit(html: string): MarkupTally {
  const tally: MarkupTally = {
    elements: 0,
    textNodes: 0,
    attributes: 0,
    shortRunCharacters: 0,
    shortRuns: 0,
    longRunCharacters: 0,
    wideLongRunCharacters: 0,
    tagBytes: 0,
    copiedAttributes: 0,
  };
  const reopenings = new FormattingReopenings();
  const rawTextContext = new RawTextContext(reopenings);
  let textStart = 0;
  let searchFrom = 0;
  while (textStart < html.length && !isOverTheLimit(tally)) {
    const tagStart = html.indexOf(LESS_THAN, searchFrom);
    if (tagStart === -1) break;
    const attributesBefore = tally.attributes;
    const tagEnd = tallyMarkup(html, tagStart, tally);
    if (tagEnd === null) {
      searchFrom = tagStart + 1;
      continue;
    }
    if (tagStart > textStart) reopenings.chargeBefore(tally);
    tallyText(html, textStart, tagStart, tally);
    rawTextContext.endTagBefore(html, tagStart);
    reopenings.markup(
      html,
      tagStart,
      tagEnd,
      tally.attributes - attributesBefore,
      tally
    );
    textStart = tagEnd + 1;
    const rawTextEnd = rawTextContext.rawTextEndAfter(html, tagStart, tagEnd);
    if (rawTextEnd !== null) {
      tallyRawText(html, textStart, rawTextEnd, tally);
      textStart = rawTextEnd;
    }
    searchFrom = textStart;
  }
  if (!isOverTheLimit(tally)) {
    if (textStart < html.length) reopenings.chargeBefore(tally);
    tallyText(html, textStart, html.length, tally);
  }
  return tally;
}

export function refuseHtmlTooLargeToParse(html: string): void {
  const tally = tallyMarkupUpToLimit(html);
  if (!isOverTheLimit(tally)) return;
  console.info('[DeckParser] page too large to parse, refused', {
    bytes: html.length,
    thresholdHeapBytes: MAX_PARSE_HEAP_BYTES,
    thresholdElements: MAX_PARSABLE_ELEMENTS,
  });
  throw new HtmlTooLargeToParseError();
}
