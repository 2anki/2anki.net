import type MarkdownIt from 'markdown-it';
import { sanitizeCardHtml } from '../../services/ApkgPreviewService/sanitize';

type Token = MarkdownIt.Token;
type StateCore = MarkdownIt.StateCore;

const MARK_START = '\uE000';
const MARK_END = '\uE001';

const STYLED_TAG_RE = /<\/?(?:div|p|span|pre)(?![a-z0-9])[^<>]*>/gi;
const STYLED_TAG_PARTS_RE = /^<(\/?)(div|p|span|pre)(?![a-z0-9])([^<>]*)>$/i;
const PRE_OPENING_RE = /^<pre(?![a-z0-9])([^<>]*)>/i;
const PRE_CLOSING_RE = /^<\/pre(?![a-z0-9])/i;
const BARE_PRE_CLOSING_RE = /^<\/pre\s*>$/i;
const MARKED_TAG_RE = /\uE000((?:[0-9a-f]{2})+)\uE001/g;
const MARKUP_IN_ATTRIBUTE_RE = /[<>]|&(?:lt|gt|#0*6[02]|#x0*3[ce])/i;
const BLOCK_TAGS = new Set(['div', 'p', 'pre']);
const MAX_RESTORED_PER_INLINE = 256;
const MAX_TAGS_IN_PRE_BODY = 256;
const TAG_START_RE = /<\/?[a-z]/gi;

const exceedsPreBodyTagLimit = (body: string): boolean =>
  (body.match(TAG_START_RE)?.length ?? 0) > MAX_TAGS_IN_PRE_BODY;

const mark = (raw: string): string =>
  `${MARK_START}${Buffer.from(raw, 'utf8').toString('hex')}${MARK_END}`;

export const markConnectorStyledTags = (text: string): string => {
  const tags = [...text.matchAll(STYLED_TAG_RE)];
  let lastPreClosing = -1;
  tags.forEach((tag, index) => {
    if (PRE_CLOSING_RE.test(tag[0])) lastPreClosing = index;
  });
  let marked = '';
  let cursor = 0;
  let preStart: number | null = null;
  tags.forEach((tag, index) => {
    const end = tag.index + tag[0].length;
    if (preStart != null) {
      if (PRE_CLOSING_RE.test(tag[0])) {
        marked += mark(text.slice(preStart, end));
        cursor = end;
        preStart = null;
      }
      return;
    }
    marked += text.slice(cursor, tag.index);
    cursor = end;
    if (index < lastPreClosing && PRE_OPENING_RE.test(tag[0])) {
      preStart = tag.index;
      return;
    }
    marked += mark(tag[0]);
  });
  return marked + text.slice(cursor);
};

interface StyledTag {
  kind: 'tag';
  raw: string;
  name: string;
  closing: boolean;
  attributes: string;
}

interface PreBlock {
  kind: 'pre';
  raw: string;
}

type Marked = StyledTag | PreBlock;

interface RestoredTag {
  restored: 'tag';
  tag: StyledTag;
  rebuilt: string | null;
}

interface RestoredBlock {
  restored: 'block';
  block: PreBlock;
  html: string | null;
}

const rebuildStyledTag = (
  closing: boolean,
  name: string,
  attributes: string
): string | null => {
  if (MARKUP_IN_ATTRIBUTE_RE.test(attributes)) return null;
  if (closing) return attributes.trim() ? null : `</${name}>`;
  if (attributes.trim() === '') return `<${name}>`;
  if (!/^\s/.test(attributes)) return null;
  const sanitized = sanitizeCardHtml(`<${name}${attributes}></${name}>`);
  const openingTag = new RegExp(`^<${name}(?:\\s[^>]*)?>`);
  return openingTag.exec(sanitized)?.[0] ?? null;
};

const renderPreBlock = (raw: string): string | null => {
  const opening = PRE_OPENING_RE.exec(raw);
  const closingAt = raw.lastIndexOf('</');
  if (opening == null || closingAt < opening[0].length) return null;
  if (!BARE_PRE_CLOSING_RE.test(raw.slice(closingAt))) return null;
  const rebuiltOpening = rebuildStyledTag(false, 'pre', opening[1]);
  if (rebuiltOpening == null) return null;
  const body = raw.slice(opening[0].length, closingAt);
  if (exceedsPreBodyTagLimit(body)) return null;
  const sanitized = sanitizeCardHtml(`<pre>${body}</pre>`);
  if (!sanitized.startsWith('<pre>') || !sanitized.endsWith('</pre>')) {
    return null;
  }
  return rebuiltOpening + sanitized.slice('<pre>'.length);
};

const decodeMark = (hex: string): Marked | null => {
  const raw = Buffer.from(hex, 'hex').toString('utf8');
  const parts = STYLED_TAG_PARTS_RE.exec(raw);
  if (parts != null) {
    const [, closingSlash, rawName, attributes] = parts;
    return {
      kind: 'tag',
      raw,
      name: rawName.toLowerCase(),
      closing: closingSlash === '/',
      attributes,
    };
  }
  return PRE_OPENING_RE.test(raw) ? { kind: 'pre', raw } : null;
};

const unmarkText = (text: string): string =>
  text.includes(MARK_START)
    ? text.replace(
        MARKED_TAG_RE,
        (whole, hex: string) => decodeMark(hex)?.raw ?? whole
      )
    : text;

const unmarkToken = (token: Token): void => {
  token.content = unmarkText(token.content);
  token.attrs?.forEach((attribute) => {
    const [, value] = attribute;
    if (typeof value === 'string') attribute[1] = unmarkText(value);
  });
  token.children?.forEach(unmarkToken);
};

type Piece = Token | RestoredTag | RestoredBlock;

interface Budget {
  remaining: number;
}

const restorePiece = (marked: Marked): RestoredTag | RestoredBlock =>
  marked.kind === 'tag'
    ? {
        restored: 'tag',
        tag: marked,
        rebuilt: rebuildStyledTag(
          marked.closing,
          marked.name,
          marked.attributes
        ),
      }
    : { restored: 'block', block: marked, html: renderPreBlock(marked.raw) };

const splitMarkedText = (
  text: string,
  budget: Budget,
  makeText: (content: string) => Token
): Piece[] => {
  const pieces: Piece[] = [];
  let cursor = 0;
  for (const match of text.matchAll(MARKED_TAG_RE)) {
    if (budget.remaining <= 0) break;
    const marked = decodeMark(match[1]);
    if (marked != null) {
      budget.remaining -= 1;
      if (match.index > cursor) {
        pieces.push(makeText(text.slice(cursor, match.index)));
      }
      pieces.push(restorePiece(marked));
      cursor = match.index + match[0].length;
    }
  }
  if (cursor < text.length) {
    pieces.push(makeText(unmarkText(text.slice(cursor))));
  }
  return pieces;
};

const isRestoredTag = (piece: Piece): piece is RestoredTag =>
  'restored' in piece && piece.restored === 'tag';
const isRestoredBlock = (piece: Piece): piece is RestoredBlock =>
  'restored' in piece && piece.restored === 'block';

const decrement = (counts: Map<string, number>, name: string): void => {
  counts.set(name, (counts.get(name) ?? 1) - 1);
};

const pairTags = (tags: RestoredTag[]): Map<RestoredTag, RestoredTag> => {
  const pairs = new Map<RestoredTag, RestoredTag>();
  const open: RestoredTag[] = [];
  const openCounts = new Map<string, number>();
  for (const piece of tags) {
    if (piece.rebuilt == null) continue;
    const { name } = piece.tag;
    if (!piece.tag.closing) {
      open.push(piece);
      openCounts.set(name, (openCounts.get(name) ?? 0) + 1);
      continue;
    }
    if (!openCounts.get(name)) continue;
    let opener = open.pop();
    while (opener != null && opener.tag.name !== name) {
      decrement(openCounts, opener.tag.name);
      opener = open.pop();
    }
    if (opener != null) {
      decrement(openCounts, name);
      pairs.set(opener, piece);
      pairs.set(piece, opener);
    }
  }
  return pairs;
};

const isBlankText = (piece: Piece): piece is Token =>
  !isRestoredTag(piece) &&
  !isRestoredBlock(piece) &&
  (piece.type === 'softbreak' ||
    (piece.type === 'text' && piece.content.trim() === ''));

const blockCloserOf = (
  piece: Piece,
  pairs: Map<RestoredTag, RestoredTag>
): RestoredTag | null => {
  if (!isRestoredTag(piece) || piece.tag.closing) return null;
  if (!BLOCK_TAGS.has(piece.tag.name)) return null;
  return pairs.get(piece) ?? null;
};

const topLevelBreaks = (
  pieces: Piece[],
  pairs: Map<RestoredTag, RestoredTag>
): Token[] | null => {
  const indexOf = new Map<Piece, number>();
  pieces.forEach((piece, index) => indexOf.set(piece, index));
  const breaks: Token[] = [];
  let blocks = 0;
  let index = 0;
  while (index < pieces.length) {
    const piece = pieces[index];
    const closer = blockCloserOf(piece, pairs);
    if (closer != null) {
      blocks += 1;
      index = (indexOf.get(closer) ?? pieces.length) + 1;
    } else if (isRestoredBlock(piece) && piece.html != null) {
      blocks += 1;
      index += 1;
    } else if (isBlankText(piece)) {
      if (piece.type === 'softbreak') breaks.push(piece);
      index += 1;
    } else {
      return null;
    }
  }
  return blocks > 0 ? breaks : null;
};

const restoreInline = (inline: Token, state: StateCore): Token[] | null => {
  const budget: Budget = { remaining: MAX_RESTORED_PER_INLINE };
  const makeText = (content: string): Token => {
    const text = new state.Token('text', '', 0);
    text.content = content;
    text.level = inline.level;
    return text;
  };
  const pieces: Piece[] = [];
  for (const child of inline.children ?? []) {
    if (child.type === 'text') {
      pieces.push(...splitMarkedText(child.content, budget, makeText));
    } else {
      unmarkToken(child);
      pieces.push(child);
    }
  }
  const pairs = pairTags(pieces.filter(isRestoredTag));
  inline.children = pieces.map((piece) => {
    if (isRestoredBlock(piece)) {
      if (piece.html == null) return makeText(piece.block.raw);
      const token = new state.Token('html_inline', '', 0);
      token.content = piece.html;
      return token;
    }
    if (!isRestoredTag(piece)) return piece;
    if (!pairs.has(piece) || piece.rebuilt == null) {
      return makeText(piece.tag.raw);
    }
    const token = new state.Token('html_inline', '', 0);
    token.content = piece.rebuilt;
    return token;
  });
  return topLevelBreaks(pieces, pairs);
};

const unwrapParagraphAround = (
  tokens: Token[],
  inlineIndex: number,
  breaks: Token[]
): void => {
  const before = tokens[inlineIndex - 1];
  const after = tokens[inlineIndex + 1];
  if (before?.type !== 'paragraph_open' || after?.type !== 'paragraph_close') {
    return;
  }
  before.hidden = true;
  after.hidden = true;
  breaks.forEach((token) => {
    token.type = 'text';
    token.content = '\n';
  });
};

const restoreConnectorStyledTags = (state: StateCore): void => {
  if (!state.src.includes(MARK_START)) return;
  state.tokens.forEach((token, index) => {
    if (token.type !== 'inline') {
      unmarkToken(token);
      return;
    }
    const breaks = restoreInline(token, state);
    if (breaks != null) {
      unwrapParagraphAround(state.tokens, index, breaks);
    }
  });
};

const connectorStyledTagsPlugin = (md: MarkdownIt.MarkdownIt): void => {
  const normalizeLink = md.normalizeLink.bind(md);
  const normalizeLinkText = md.normalizeLinkText.bind(md);
  md.normalizeLink = (url) => normalizeLink(unmarkText(url));
  md.normalizeLinkText = (url) => normalizeLinkText(unmarkText(url));
  md.core.ruler.push('connector-styled-tags', restoreConnectorStyledTags);
};

export default connectorStyledTagsPlugin;
