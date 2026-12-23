import { html as parse5Html, parse } from 'parse5';
import type { Token, TreeAdapter, TreeAdapterTypeMap } from 'parse5';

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

// parse5 grows text, comments, tag names and attribute names and values one
// character at a time. V8 copies a piece shorter than 13 characters flat but
// keeps a longer one as a rope of one cell per character, and a character
// outside Latin-1 adds a string of its own to each cell. Returns the length
// charged as a long run, or 0 for a short piece.
function tallyPiece(
  text: string,
  from: number,
  to: number,
  tally: MarkupTally
): number {
  const length = to - from;
  if (length < LONG_RUN_LENGTH) return 0;
  tally.longRunCharacters += length;
  for (let index = from; index < to; index++) {
    if (text.charCodeAt(index) > LAST_ONE_BYTE_CHARACTER) {
      tally.wideLongRunCharacters++;
    }
  }
  return length;
}

function tallyTagPiece(text: string, tally: MarkupTally): void {
  if (tallyPiece(text, 0, text.length, tally) === 0) {
    tally.tagBytes += text.length;
  }
}

// parse5 starts a new text token where text turns to whitespace or back.
function tallyTextRuns(text: string, tally: MarkupTally): void {
  let runStart = 0;
  let runIsWhitespace = isWhitespace(text.charCodeAt(0));
  for (let index = 1; index <= text.length; index++) {
    const whitespace =
      index < text.length && isWhitespace(text.charCodeAt(index));
    if (index === text.length || whitespace !== runIsWhitespace) {
      if (tallyPiece(text, runStart, index, tally) === 0) {
        tally.shortRuns++;
        tally.shortRunCharacters += index - runStart;
      }
      runStart = index;
      runIsWhitespace = whitespace;
    }
  }
}

const START_AND_END_TAG_PUNCTUATION = 5;
const ATTRIBUTE_PUNCTUATION = 4;
const COMMENT_PUNCTUATION = 7;

// The counter's nodes keep only what parse5's tree builder reads back: the
// name, namespace and attributes of an open element, its parent, and whether
// text would merge into the text node before the insertion point. No node
// keeps its children or any text, so a closed subtree is garbage at once.
interface CountedNode {
  tagName: string;
  namespaceURI: parse5Html.NS;
  attrs: Token.Attribute[];
  parent: CountedNode | null;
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
    copiedAttributes: 0,
  };

  private readonly attributeListsSeen = new WeakSet<Token.Attribute[]>();

  element(tagName: string, attrs: Token.Attribute[]): void {
    this.tally.elements++;
    if (attrs.length > 0 && this.attributeListsSeen.has(attrs)) {
      this.tally.copiedAttributes += Math.max(
        0,
        attrs.length - ATTRIBUTES_A_COPY_HOLDS_FREE
      );
    } else {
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
    if (tallyPiece(data, 0, data.length, this.tally) === 0) {
      this.tally.tagBytes += data.length + COMMENT_PUNCTUATION;
    }
    this.stopPastTheLimit();
  }

  private stopPastTheLimit(): void {
    if (isOverTheLimit(this.tally)) throw new ParseLimitReached();
  }
}

function attach(parent: CountedNode, node: CountedNode): void {
  node.parent = parent;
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
      attach(parentNode, newNode);
      parentNode.lastChildIsText = false;
    },
    insertBefore(parentNode, newNode, referenceNode) {
      attach(parentNode, newNode);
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
      return templateElement.templateContent;
    },
    setDocumentType() {},
    setDocumentMode(document, mode) {
      document.documentMode = mode;
    },
    getDocumentMode: (document) => document.documentMode,
    detachNode(node) {
      node.parent = null;
    },
    insertText(parentNode, text) {
      counter.text(text, !parentNode.lastChildIsText);
      parentNode.lastChildIsText = true;
    },
    insertTextBefore(_parentNode, text, referenceNode) {
      counter.text(text, !referenceNode.textBefore);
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

const MARKUP_PUNCTUATION = new Set(
  ['<', '>', '=', '"', "'", '&'].map((mark) => mark.charCodeAt(0))
);
const END_OF_PAGE_BREAK = '<'.charCodeAt(0);

// parse5's tokenizer builds a whole text token, comment or attribute value
// as one rope before the tree builder sees it, so on a page of one long run
// the counter would allocate that rope itself. A stretch with no markup
// punctuation and no switch between whitespace and text lies inside one
// such piece, so its long stretches are a floor on the parse heap, read in
// one pass without allocating.
function longRunHeapFloor(html: string): number {
  let longRunCharacters = 0;
  let runStart = 0;
  let runIsWhitespace = isWhitespace(html.charCodeAt(0));
  for (let index = 0; index <= html.length; index++) {
    const code =
      index < html.length ? html.charCodeAt(index) : END_OF_PAGE_BREAK;
    const breaksTheRun = MARKUP_PUNCTUATION.has(code);
    const whitespace = isWhitespace(code);
    if (breaksTheRun || whitespace !== runIsWhitespace) {
      const length = index - runStart;
      if (length >= LONG_RUN_LENGTH) longRunCharacters += length;
      runStart = breaksTheRun ? index + 1 : index;
      runIsWhitespace = whitespace;
    }
  }
  return longRunCharacters * HEAP_BYTES_PER_LONG_RUN_CHARACTER;
}

// Runs parse5's own tree builder, the one cheerio.load runs, so every
// element it creates is counted, repairs, reopened formatting and
// adoption-agency clones included, with the same scripting setting cheerio
// passes. Parsing stops as soon as the tally passes the limit.
export function tallyMarkupUpToLimit(html: string): MarkupTally {
  const counter = new ParseCounter();
  try {
    parse(html, {
      treeAdapter: countingTreeAdapter(counter),
      scriptingEnabled: true,
    });
  } catch (error) {
    if (!(error instanceof ParseLimitReached)) throw error;
  }
  return counter.tally;
}

function isTooLargeToParse(html: string): boolean {
  return (
    longRunHeapFloor(html) > MAX_PARSE_HEAP_BYTES ||
    isOverTheLimit(tallyMarkupUpToLimit(html))
  );
}

export function refuseHtmlTooLargeToParse(html: string): void {
  if (!isTooLargeToParse(html)) return;
  console.info('[DeckParser] page too large to parse, refused', {
    bytes: html.length,
    thresholdHeapBytes: MAX_PARSE_HEAP_BYTES,
    thresholdElements: MAX_PARSABLE_ELEMENTS,
  });
  throw new HtmlTooLargeToParseError();
}
