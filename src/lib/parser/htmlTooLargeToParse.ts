import { html as parse5Html, Parser, Tokenizer } from 'parse5';
import type {
  ParserOptions,
  Token,
  TokenHandler,
  TokenizerOptions,
  TreeAdapter,
  TreeAdapterTypeMap,
} from 'parse5';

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
// A rope cell is a 32-byte ConsString and a character outside Latin-1 adds
// its own 24-byte one-character string (Node 22 x64, no pointer
// compression). cheerio.load held 32 to 33 bytes a character of one long
// Latin-1 run and 56 of one long CJK run.
export const HEAP_BYTES_PER_LONG_RUN_CHARACTER = 32;
export const HEAP_BYTES_PER_WIDE_LONG_RUN_CHARACTER = 24;
export const HEAP_BYTES_PER_WIDE_PIECE_CHARACTER =
  HEAP_BYTES_PER_LONG_RUN_CHARACTER + HEAP_BYTES_PER_WIDE_LONG_RUN_CHARACTER;
export const HEAP_BYTES_PER_TAG_BYTE = 2;
// Every element cheerio builds, a new one or a reopened or cloned formatting
// element, puts its attributes into three dictionaries (attribs and the two
// namespace maps). 20 bold tags of 1 to 301 attributes, reopened 20,000 and
// 40,000 times: two attributes a copy cost nothing past
// HEAP_BYTES_PER_ELEMENT, and each one past those held at most 220 bytes a
// copy, just past a dictionary doubling. New elements of 702 one- and
// two-letter names held 210 bytes an attribute, of 1,500 names 196, so a new
// element pays this rate past the free ones on top of its attribute tokens.
export const HEAP_BYTES_PER_DICTIONARY_ATTRIBUTE = 240;
export const ATTRIBUTES_AN_ELEMENT_HOLDS_FREE = 2;
export const MAX_PARSE_HEAP_BYTES = 960_000_000;
// A backstop for element shapes the per-element rates misjudge: above the
// 500,000 element toggle that converts in the 1 GB child, below the 1.35
// million reopened bolds a 45 KB page can build.
export const MAX_PARSABLE_ELEMENTS = 900_000;

// cheerio, its serialiser and the parser's own walks recurse at least once a
// level. The deepest page the parser is tested to convert, 200 toggles with
// their indented blocks, is 805 levels, so the limit has to stay above that.
export const MAX_NESTING_LEVELS = 1000;

// The tag work of a page is the sum, over every start and end tag and every
// run of text read while formatting is open, of the elements open when the
// tree builder reads it, plus, for each attribute name, the attributes its
// tag already holds, for each formatting tag, the formatting and the
// attributes of the formatting of its name, for each look through the
// formatting, its length, and for each formatting reopened, the elements
// open. parse5 walks the open elements or the formatting for each of those,
// so the work of reading a page grows with this sum, not with its size alone.
// It bounds the readers in the server process.
// Of the real fixtures, the densest holds 0.44 a character and the heaviest
// 23.7 an element: a page that dense at the 5 MB empty-deck reading cap is
// 2.2 million, 13 times under the limit, and one that heavy at the 900,000
// element limit is 21.4 million, 1.4 times under. A page nested 990 levels
// deep passes it in about 30,000 tags.
export const MAX_IN_PROCESS_TAG_WORK = 30_000_000;

// parse5 moves the top-level nodes of a fragment out of its own root one at a
// time, shifting the ones left behind, and cheerio's replaceWith moves them
// again, so a card of n top-level nodes costs about n squared. 200,000
// paragraphs in one card read for 50 seconds; at this limit, about 14,000
// top-level nodes, one read takes at most about a second. A page as heavy as
// the heaviest real fixture at the element limit holds 21.4 million.
export const MAX_FRAGMENT_TAG_WORK = 100_000_000;

// parse5 compares each attribute name with the ones its tag already holds, so
// the work of one tag grows with the square of its attributes. The real
// fixtures hold at most 4 on a tag.
export const MAX_ATTRIBUTES_PER_TAG = 1000;

const HTML_TOO_LARGE_TO_PARSE = 'HtmlTooLargeToParseError';
const HTML_NESTED_TOO_DEEPLY = 'HtmlNestedTooDeeplyError';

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

export class HtmlNestedTooDeeplyError extends Error {
  constructor() {
    super(`html_nested_too_deeply: over ${MAX_NESTING_LEVELS} levels`);
    this.name = HTML_NESTED_TOO_DEEPLY;
  }
}

export function isHtmlNestedTooDeeplyError(err: unknown): err is Error {
  return err instanceof Error && err.name === HTML_NESTED_TOO_DEEPLY;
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
  dictionaryAttributes: number;
  deepestLevel: number;
  tagWork: number;
  mostAttributesOnATag: number;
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
    tally.dictionaryAttributes * HEAP_BYTES_PER_DICTIONARY_ATTRIBUTE
  );
}

function isOverTheLimit(tally: MarkupTally): boolean {
  return (
    tally.elements > MAX_PARSABLE_ELEMENTS ||
    tally.mostAttributesOnATag > MAX_ATTRIBUTES_PER_TAG ||
    heapBytesOf(tally) > MAX_PARSE_HEAP_BYTES
  );
}

function isNestedTooDeeply(tally: MarkupTally): boolean {
  return tally.deepestLevel > MAX_NESTING_LEVELS;
}

// One request reads its pages out of one budget, so a request of many pages
// is held to the work of one. A refused page spends what was read of it.
export class TagWorkBudget {
  private remaining = MAX_IN_PROCESS_TAG_WORK;

  get left(): number {
    return Math.max(0, this.remaining);
  }

  spend(tagWork: number): void {
    this.remaining -= tagWork;
  }
}

const NUL = 0;
const TAB = 9;
const LINE_FEED = 10;
const FORM_FEED = 12;
const CARRIAGE_RETURN = 13;
const SPACE = 32;
const LAST_ONE_BYTE_CHARACTER = 255;
const LONG_RUN_LENGTH = 13;

class GrowingRope {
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
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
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

// parse5 grows text, comments, tag names and attribute names and values one
// code point at a time. V8 keeps the first 12 code units of a piece flat and
// adds a rope cell for each code point after them, and a code point outside
// Latin-1 adds a string of its own to its cell. Charges the cells as long-run
// characters and returns the code units kept flat.
function tallyPiece(
  text: string,
  from: number,
  to: number,
  tally: MarkupTally
): number {
  if (to - from < LONG_RUN_LENGTH) return to - from;
  const rope = new GrowingRope();
  for (let index = from; index < to; index++) {
    const code = text.charCodeAt(index);
    if (
      isHighSurrogate(code) &&
      index + 1 < to &&
      isLowSurrogate(text.charCodeAt(index + 1))
    ) {
      rope.append(2, true);
      index++;
    } else {
      rope.append(1, code > LAST_ONE_BYTE_CHARACTER);
    }
  }
  tally.longRunCharacters += rope.cells;
  tally.wideLongRunCharacters += rope.wideCells;
  return rope.flatUnits;
}

function tallyTagPiece(text: string, tally: MarkupTally): void {
  tally.tagBytes += tallyPiece(text, 0, text.length, tally);
}

// parse5 starts a new text token where text turns to whitespace or back.
function tallyTextRuns(text: string, tally: MarkupTally): void {
  let runStart = 0;
  let runIsWhitespace = isWhitespace(text.charCodeAt(0));
  for (let index = 1; index <= text.length; index++) {
    const whitespace =
      index < text.length && isWhitespace(text.charCodeAt(index));
    if (index === text.length || whitespace !== runIsWhitespace) {
      tally.shortRuns++;
      tally.shortRunCharacters += tallyPiece(text, runStart, index, tally);
      runStart = index;
      runIsWhitespace = whitespace;
    }
  }
}

const START_AND_END_TAG_PUNCTUATION = 5;
const ATTRIBUTE_PUNCTUATION = 4;
const COMMENT_PUNCTUATION = 7;

// The counter's nodes keep only what parse5's tree builder reads back: the
// name, namespace and attributes of an open element, its parent, how many
// children it holds, and whether text would merge into the text node before
// the insertion point. No node keeps its children or any text, so a closed
// subtree is garbage at once.
interface CountedNode {
  tagName: string;
  namespaceURI: parse5Html.NS;
  attrs: Token.Attribute[];
  parent: CountedNode | null;
  level: number;
  childCount: number;
  lastChildIsText: boolean;
  textBefore: boolean;
  templateContent: CountedNode | null;
  documentMode: parse5Html.DOCUMENT_MODE;
}

interface CountedTreeMap extends TreeAdapterTypeMap {
  node: CountedNode;
  parentNode: CountedNode;
  childNode: CountedNode;
  document: CountedNode;
  documentFragment: CountedNode;
  element: CountedNode;
  commentNode: CountedNode;
  textNode: CountedNode;
  template: CountedNode;
  documentType: CountedNode;
}

const NO_ATTRIBUTES: Token.Attribute[] = [];

function countedNode(
  tagName: string,
  namespaceURI: parse5Html.NS,
  attrs: Token.Attribute[]
): CountedNode {
  return {
    tagName,
    namespaceURI,
    attrs,
    parent: null,
    level: 0,
    childCount: 0,
    lastChildIsText: false,
    textBefore: false,
    templateContent: null,
    documentMode: parse5Html.DOCUMENT_MODE.NO_QUIRKS,
  };
}

class ParseLimitReached extends Error {}

class ParseCounter {
  readonly tally: MarkupTally = {
    elements: 0,
    textNodes: 0,
    attributes: 0,
    shortRunCharacters: 0,
    shortRuns: 0,
    longRunCharacters: 0,
    wideLongRunCharacters: 0,
    tagBytes: 0,
    dictionaryAttributes: 0,
    deepestLevel: 0,
    tagWork: 0,
    mostAttributesOnATag: 0,
  };

  constructor(private readonly tagWorkLimit: number) {}

  private readonly attributeListsSeen = new WeakSet<Token.Attribute[]>();

  element(tagName: string, attrs: Token.Attribute[]): void {
    this.tally.elements++;
    this.tally.dictionaryAttributes += Math.max(
      0,
      attrs.length - ATTRIBUTES_AN_ELEMENT_HOLDS_FREE
    );
    if (attrs.length === 0 || !this.attributeListsSeen.has(attrs)) {
      if (attrs.length > 0) this.attributeListsSeen.add(attrs);
      this.tally.tagBytes += 2 * tagName.length + START_AND_END_TAG_PUNCTUATION;
      this.attributes(attrs);
    }
    this.stopPastTheLimit();
  }

  attributes(attrs: Token.Attribute[]): void {
    this.tally.attributes += attrs.length;
    for (const attribute of attrs) {
      this.tally.tagBytes += ATTRIBUTE_PUNCTUATION;
      tallyTagPiece(attribute.name, this.tally);
      tallyTagPiece(attribute.value, this.tally);
    }
  }

  text(text: string, startsANode: boolean): void {
    if (text.length === 0) return;
    if (startsANode) this.tally.textNodes++;
    tallyTextRuns(text, this.tally);
    this.stopPastTheLimit();
  }

  comment(data: string): void {
    this.tally.textNodes++;
    this.tally.tagBytes +=
      tallyPiece(data, 0, data.length, this.tally) + COMMENT_PUNCTUATION;
    this.stopPastTheLimit();
  }

  reachLevel(level: number): void {
    if (level <= this.tally.deepestLevel) return;
    this.tally.deepestLevel = level;
    this.stopPastTheLimit();
  }

  tag(openElements: number): void {
    this.tally.tagWork += openElements;
    this.stopPastTheLimit();
  }

  attributeName(attributesHeld: number): void {
    this.tally.tagWork += attributesHeld;
    this.tally.mostAttributesOnATag = Math.max(
      this.tally.mostAttributesOnATag,
      attributesHeld + 1
    );
    this.stopPastTheLimit();
  }

  private stopPastTheLimit(): void {
    if (
      isOverTheLimit(this.tally) ||
      isNestedTooDeeply(this.tally) ||
      this.tally.tagWork > this.tagWorkLimit
    ) {
      throw new ParseLimitReached();
    }
  }
}

// parse5 re-attaches a node only to repair misnested formatting, which never
// moves it deeper, so the level it had stays an upper bound and its open
// descendants need no update. The clones that repair builds are filled before
// they are attached, so they take their level from the child. The count is
// exact on well-nested pages and can read high on misnested ones.
function attach(
  parent: CountedNode,
  node: CountedNode,
  counter: ParseCounter
): void {
  node.parent = parent;
  if (parent.level === 0) parent.level = Math.max(0, node.level - 1);
  node.level = Math.max(node.level, parent.level + 1);
  counter.reachLevel(node.level);
}

function countingTreeAdapter(
  counter: ParseCounter
): TreeAdapter<CountedTreeMap> {
  return {
    createDocument: () => countedNode('#document', parse5Html.NS.HTML, []),
    createDocumentFragment: () =>
      countedNode('#document-fragment', parse5Html.NS.HTML, []),
    createElement(tagName, namespaceURI, attrs) {
      counter.element(tagName, attrs);
      return countedNode(tagName, namespaceURI, attrs);
    },
    createCommentNode(data) {
      counter.comment(data);
      return countedNode('#comment', parse5Html.NS.HTML, NO_ATTRIBUTES);
    },
    createTextNode: () => countedNode('#text', parse5Html.NS.HTML, []),
    appendChild(parentNode, newNode) {
      attach(parentNode, newNode, counter);
      parentNode.childCount++;
      parentNode.lastChildIsText = false;
    },
    insertBefore(parentNode, newNode, referenceNode) {
      counter.tag(parentNode.childCount);
      attach(parentNode, newNode, counter);
      parentNode.childCount++;
      referenceNode.textBefore = false;
    },
    setTemplateContent(templateElement, contentElement) {
      templateElement.templateContent = contentElement;
    },
    getTemplateContent(templateElement) {
      templateElement.templateContent ??= countedNode(
        '#document-fragment',
        parse5Html.NS.HTML,
        []
      );
      templateElement.templateContent.level = templateElement.level + 1;
      return templateElement.templateContent;
    },
    setDocumentType() {},
    setDocumentMode(document, mode) {
      document.documentMode = mode;
    },
    getDocumentMode: (document) => document.documentMode,
    detachNode(node) {
      if (node.parent != null) {
        counter.tag(node.parent.childCount);
        node.parent.childCount = Math.max(0, node.parent.childCount - 1);
      }
      node.parent = null;
    },
    insertText(parentNode, text) {
      const startsANode = !parentNode.lastChildIsText;
      counter.text(text, startsANode);
      if (startsANode) parentNode.childCount++;
      parentNode.lastChildIsText = true;
    },
    insertTextBefore(parentNode, text, referenceNode) {
      const startsANode = !referenceNode.textBefore;
      counter.tag(parentNode.childCount * (startsANode ? 2 : 1));
      counter.text(text, startsANode);
      if (startsANode) parentNode.childCount++;
      referenceNode.textBefore = true;
    },
    adoptAttributes(_recipient, attrs) {
      counter.attributes(attrs);
    },
    getFirstChild: () => null,
    getChildNodes: () => [],
    getParentNode: (node) => node.parent,
    getAttrList: (element) => element.attrs,
    getTagName: (element) => element.tagName,
    getNamespaceURI: (element) => element.namespaceURI,
    getTextNodeContent: () => '',
    getCommentNodeContent: () => '',
    getDocumentTypeNodeName: () => '',
    getDocumentTypeNodePublicId: () => '',
    getDocumentTypeNodeSystemId: () => '',
    isTextNode: (node): node is CountedNode => node.tagName === '#text',
    isCommentNode: (node): node is CountedNode => node.tagName === '#comment',
    isDocumentTypeNode: (node): node is CountedNode =>
      node.tagName === '#doctype',
    isElementNode: (node): node is CountedNode => !node.tagName.startsWith('#'),
    setNodeSourceCodeLocation() {},
    getNodeSourceCodeLocation: () => undefined,
    updateNodeSourceCodeLocation() {},
  };
}

// parse5's tokenizer builds each piece whole before the tree builder sees
// it, so a page whose pieces outgrow the heap would stop the counter's own
// parse. Which piece a character lands in depends on tokenizer state, so this
// ceiling follows none: it charges every code unit as a rope cell, and every
// NUL or code point outside Latin-1 as a wide one. No character builds more:
// a reference decodes to at most two code points from at least three
// written characters, a NUL to one replacement character, and text merged
// into a text node adds at most one cell a token.
export function pieceHeapCeiling(html: string): number {
  let bytes = 0;
  for (let index = 0; index < html.length; index++) {
    const code = html.charCodeAt(index);
    if (code === NUL || code > LAST_ONE_BYTE_CHARACTER) {
      bytes += HEAP_BYTES_PER_WIDE_PIECE_CHARACTER;
      if (isHighSurrogate(code) && isLowSurrogate(html.charCodeAt(index + 1)))
        index++;
    } else {
      bytes += HEAP_BYTES_PER_LONG_RUN_CHARACTER;
    }
  }
  return bytes;
}

class AttributeCountingTokenizer extends Tokenizer {
  constructor(
    options: TokenizerOptions,
    handler: TokenHandler,
    private readonly counter: ParseCounter
  ) {
    super(options, handler);
  }

  protected override _leaveAttrName(): void {
    const token = this.currentToken;
    if (token != null && 'attrs' in token) {
      this.counter.attributeName(token.attrs.length);
    }
    super._leaveAttrName();
  }
}

// Each of these walks the formatting list, so each charges its length.
function chargeEachScanOfTheFormatting(
  formatting: Parser<CountedTreeMap>['activeFormattingElements'],
  counter: ParseCounter
): void {
  const chargeTheScan =
    <A extends unknown[], R>(scan: (...args: A) => R) =>
    (...args: A): R => {
      counter.tag(formatting.entries.length);
      return scan(...args);
    };
  formatting.getElementEntryInScopeWithTagName = chargeTheScan(
    formatting.getElementEntryInScopeWithTagName.bind(formatting)
  );
  formatting.getElementEntry = chargeTheScan(
    formatting.getElementEntry.bind(formatting)
  );
  formatting.removeEntry = chargeTheScan(
    formatting.removeEntry.bind(formatting)
  );
  formatting.insertElementAfterBookmark = chargeTheScan(
    formatting.insertElementAfterBookmark.bind(formatting)
  );
  formatting.clearToLastMarker = chargeTheScan(
    formatting.clearToLastMarker.bind(formatting)
  );
}

const FORMATTING_A_LIST_HOLDS_UNCHECKED = 3;
// Each attribute read builds an object of its own. Charged at four, 2,659
// zero-attribute bolds after three of 900 attributes, the most that pass, took
// cheerio.load 1.0 s, as long as the most stray end tags that pass.
const WORK_PER_ATTRIBUTE_LIST_READ = 4;

// Before it adds formatting to a list of three or more entries, parse5 walks
// the entries up to the last marker and reads the attribute list of each one
// with the new tag's name, which cheerio's tree builds afresh on every read.
// Only an entry with as many attributes as the new tag is compared with it,
// so this covers the compare too.
function attributesOfTheFormattingNamed(
  formatting: Parser<CountedTreeMap>['activeFormattingElements'],
  element: CountedNode
): number {
  if (formatting.entries.length < FORMATTING_A_LIST_HOLDS_UNCHECKED) return 0;
  let work = element.attrs.length + 1;
  for (const entry of formatting.entries) {
    if (!('element' in entry)) break;
    work++;
    if (
      entry.element.tagName === element.tagName &&
      entry.element.namespaceURI === element.namespaceURI
    ) {
      work += entry.element.attrs.length * WORK_PER_ATTRIBUTE_LIST_READ;
    }
  }
  return work;
}

// The parser cheerio.load runs, charging each start and end tag, and each
// run of text read while formatting is open, the elements open when the tree
// builder reads it, each attribute name the ones its tag already holds, and
// each formatting tag the attributes of the formatting it is compared with.
// The tree cheerio builds keeps each node's children in an array, so placing
// a node before another, or taking one out, walks and shifts its siblings, and
// each is charged the children of its parent. Moving the children of one node
// to another takes them off the front one at a time, so it is charged the
// children left at each step.
function tagCountingParser(counter: ParseCounter) {
  return class TagCountingParser extends Parser<CountedTreeMap> {
    constructor(
      options?: ParserOptions<CountedTreeMap>,
      document?: CountedTreeMap['document'],
      fragmentContext?: CountedTreeMap['element'] | null
    ) {
      super(options, document, fragmentContext);
      this.tokenizer = new AttributeCountingTokenizer(
        this.options,
        this,
        counter
      );
      const formatting = this.activeFormattingElements;
      const pushFormatting = formatting.pushElement.bind(formatting);
      formatting.pushElement = (element, token) => {
        counter.tag(attributesOfTheFormattingNamed(formatting, element));
        pushFormatting(element, token);
      };
      chargeEachScanOfTheFormatting(formatting, counter);
    }

    override _reconstructActiveFormattingElements(): void {
      const entries = this.activeFormattingElements.entries.length;
      if (entries === 0) {
        super._reconstructActiveFormattingElements();
        return;
      }
      counter.tag(entries);
      const openBefore = this.openElements.stackTop;
      super._reconstructActiveFormattingElements();
      const reopened = this.openElements.stackTop - openBefore;
      counter.tag(reopened * (this.openElements.stackTop + 1));
    }

    override onCharacter(token: Token.CharacterToken): void {
      this.chargeTextUnderFormatting();
      super.onCharacter(token);
    }

    override onWhitespaceCharacter(token: Token.CharacterToken): void {
      this.chargeTextUnderFormatting();
      super.onWhitespaceCharacter(token);
    }

    override onNullCharacter(token: Token.CharacterToken): void {
      this.chargeTextUnderFormatting();
      super.onNullCharacter(token);
    }

    private chargeTextUnderFormatting(): void {
      if (this.activeFormattingElements.entries.length > 0) {
        counter.tag(this.openElements.stackTop + 1);
      }
    }

    private fragmentRoot: CountedNode | null = null;

    override _insertFakeRootElement(): void {
      super._insertFakeRootElement();
      this.fragmentRoot = this.openElements.current ?? null;
    }

    override _adoptNodes(
      donor: CountedNode | null,
      recipient: CountedNode
    ): void {
      const from = donor ?? this.fragmentRoot;
      if (from == null) return;
      const moved = from.childCount;
      counter.tag((moved * (moved + 1)) / 2);
      if (moved === 0) return;
      recipient.childCount += moved;
      recipient.lastChildIsText = from.lastChildIsText;
      from.childCount = 0;
      from.lastChildIsText = false;
    }

    override onStartTag(token: Token.TagToken): void {
      counter.tag(this.openElements.stackTop + 1);
      super.onStartTag(token);
    }

    override onEndTag(token: Token.TagToken): void {
      counter.tag(this.openElements.stackTop + 1);
      super.onEndTag(token);
    }
  };
}

function tallyUpToLimit(
  build: (
    options: ParserOptions<CountedTreeMap>,
    counter: ParseCounter
  ) => void,
  tagWorkLimit = Number.POSITIVE_INFINITY
): MarkupTally {
  const counter = new ParseCounter(tagWorkLimit);
  try {
    build(
      {
        treeAdapter: countingTreeAdapter(counter),
        scriptingEnabled: true,
      },
      counter
    );
  } catch (error) {
    if (!(error instanceof ParseLimitReached)) throw error;
  }
  return counter.tally;
}

// Runs parse5's own tree builder, the one cheerio.load runs, so every
// element it creates is counted, repairs, reopened formatting and
// adoption-agency clones included, with the same scripting setting cheerio
// passes. Parsing stops as soon as the tally passes the limit.
export function tallyMarkupUpToLimit(html: string): MarkupTally {
  return tallyUpToLimit(parseDocument(html));
}

function parseDocument(html: string) {
  return (options: ParserOptions<CountedTreeMap>, counter: ParseCounter) => {
    tagCountingParser(counter).parse(html, options);
  };
}

// The same, stopping as well once the tag work passes the in-process limit.
export function tallyMarkupUpToTagWorkLimit(html: string): MarkupTally {
  return tallyUpToLimit(parseDocument(html), MAX_IN_PROCESS_TAG_WORK);
}

// The same for cheerio.load in fragment mode and for a string handed to
// replaceWith, which parse5 reads by other rules than a document. parse5 holds
// a fragment under one element of its own, so the level reads one high.
export function tallyFragmentUpToLimit(
  html: string,
  tagWorkLimit = Number.POSITIVE_INFINITY
): MarkupTally {
  return tallyUpToLimit((options, counter) => {
    const parser = tagCountingParser(counter).getFragmentParser(null, options);
    parser.tokenizer.write(html, true);
    parser.getFragment();
  }, tagWorkLimit);
}

export function refuseNestedTooDeeply(html: string): never {
  console.info('[DeckParser] page nested too deeply to convert, refused', {
    bytes: html.length,
    thresholdLevels: MAX_NESTING_LEVELS,
  });
  throw new HtmlNestedTooDeeplyError();
}

function refuseOverTheTagWorkLimit(html: string, tagWorkLeft: number): never {
  console.info(
    '[DeckParser] page over the in-process tag work limit, refused',
    {
      bytes: html.length,
      tagWorkLeft,
      thresholdTagWork: MAX_IN_PROCESS_TAG_WORK,
    }
  );
  throw new HtmlNestedTooDeeplyError();
}

function refuseOverTheLimit(
  html: string,
  tallyOf: (html: string) => MarkupTally
): void {
  const tally =
    pieceHeapCeiling(html) > MAX_PARSE_HEAP_BYTES ? null : tallyOf(html);
  if (tally != null && isNestedTooDeeply(tally)) refuseNestedTooDeeply(html);
  if (tally != null && !isOverTheLimit(tally)) return;
  console.info('[DeckParser] page too large to parse, refused', {
    bytes: html.length,
    thresholdHeapBytes: MAX_PARSE_HEAP_BYTES,
    thresholdElements: MAX_PARSABLE_ELEMENTS,
    thresholdAttributesPerTag: MAX_ATTRIBUTES_PER_TAG,
  });
  throw new HtmlTooLargeToParseError();
}

export function refuseHtmlTooLargeToParse(html: string): void {
  refuseOverTheLimit(html, tallyMarkupUpToLimit);
}

export function refuseHtmlFragmentTooLargeToParse(html: string): void {
  refuseOverTheLimit(html, (fragment) => {
    const tally = tallyFragmentUpToLimit(fragment, MAX_FRAGMENT_TAG_WORK);
    if (tally.tagWork > MAX_FRAGMENT_TAG_WORK) {
      console.info(
        '[DeckParser] card over the fragment tag work limit, refused',
        { bytes: fragment.length, thresholdTagWork: MAX_FRAGMENT_TAG_WORK }
      );
      throw new HtmlNestedTooDeeplyError();
    }
    return tally;
  });
}

// For a reader in the server process, which also bounds the tag work. A
// reader of several pages passes the budget of its request.
export function refuseHtmlTooLargeToReadInProcess(
  html: string,
  budget: TagWorkBudget = new TagWorkBudget()
): void {
  refuseOverTheLimit(html, (page) => {
    const tagWorkLeft = budget.left;
    if (tagWorkLeft === 0) refuseOverTheTagWorkLimit(page, tagWorkLeft);
    const tally = tallyUpToLimit(parseDocument(page), tagWorkLeft);
    budget.spend(tally.tagWork);
    if (tally.tagWork > tagWorkLeft) {
      refuseOverTheTagWorkLimit(page, tagWorkLeft);
    }
    return tally;
  });
}

function isFit(html: string, refuse: (html: string) => void): boolean {
  try {
    refuse(html);
    return true;
  } catch (error) {
    if (
      isHtmlNestedTooDeeplyError(error) ||
      isHtmlTooLargeToParseError(error)
    ) {
      return false;
    }
    throw error;
  }
}

// For a reader that has something sensible to do without the page.
export function isHtmlFitToParse(html: string): boolean {
  return isFit(html, refuseHtmlTooLargeToParse);
}

export function isHtmlFitToReadInProcess(
  html: string,
  budget: TagWorkBudget = new TagWorkBudget()
): boolean {
  return isFit(html, (page) => refuseHtmlTooLargeToReadInProcess(page, budget));
}
