import type MarkdownIt from 'markdown-it';
import { sanitizeCardHtml } from '../../services/ApkgPreviewService/sanitize';

type Token = MarkdownIt.Token;
type StateCore = MarkdownIt.StateCore;

const MARK_START = '\uE000';
const MARK_END = '\uE001';

const STYLED_TAG_RE = /<\/?(?:div|p|span|pre)(?![a-z0-9])[^<>]*>/gi;
const STYLED_TAG_PARTS_RE = /^<(\/?)(div|p|span|pre)(?![a-z0-9])([^<>]*)>$/i;
const MARKED_TAG_RE = /\uE000((?:[0-9a-f]{2})+)\uE001/g;
const MARKUP_IN_ATTRIBUTE_RE = /[<>]|&(?:lt|gt|#0*6[02]|#x0*3[ce])/i;
const BLOCK_TAGS = new Set(['div', 'p', 'pre']);

export const markConnectorStyledTags = (text: string): string =>
  text.replace(
    STYLED_TAG_RE,
    (tag) =>
      `${MARK_START}${Buffer.from(tag, 'utf8').toString('hex')}${MARK_END}`
  );

interface StyledTag {
  raw: string;
  name: string;
  closing: boolean;
  rebuilt: string | null;
}

const rebuildStyledTag = (
  closing: boolean,
  name: string,
  attributes: string
): string | null => {
  if (MARKUP_IN_ATTRIBUTE_RE.test(attributes)) return null;
  if (closing) return attributes.trim() ? null : `</${name}>`;
  if (attributes && !/^\s/.test(attributes)) return null;
  const sanitized = sanitizeCardHtml(`<${name}${attributes}></${name}>`);
  const openingTag = new RegExp(`^<${name}(?:\\s[^>]*)?>`);
  return openingTag.exec(sanitized)?.[0] ?? null;
};

const decodeMarkedTag = (hex: string): StyledTag | null => {
  const raw = Buffer.from(hex, 'hex').toString('utf8');
  const parts = STYLED_TAG_PARTS_RE.exec(raw);
  if (parts == null) return null;
  const [, closingSlash, rawName, attributes] = parts;
  const closing = closingSlash === '/';
  const name = rawName.toLowerCase();
  return {
    raw,
    name,
    closing,
    rebuilt: rebuildStyledTag(closing, name, attributes),
  };
};

const unmarkText = (text: string): string =>
  text.includes(MARK_START)
    ? text.replace(
        MARKED_TAG_RE,
        (whole, hex: string) => decodeMarkedTag(hex)?.raw ?? whole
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

type Piece = { text: string } | { tag: StyledTag };

const splitMarkedText = (text: string): Piece[] => {
  const pieces: Piece[] = [];
  let cursor = 0;
  for (const match of text.matchAll(MARKED_TAG_RE)) {
    const tag = decodeMarkedTag(match[1]);
    if (tag != null) {
      pieces.push({ text: text.slice(cursor, match.index) });
      pieces.push({ tag });
      cursor = match.index + match[0].length;
    }
  }
  pieces.push({ text: text.slice(cursor) });
  return pieces.filter((piece) => !('text' in piece) || piece.text !== '');
};

const pairTags = (tags: StyledTag[]): Map<StyledTag, StyledTag> => {
  const pairs = new Map<StyledTag, StyledTag>();
  const open: StyledTag[] = [];
  for (const tag of tags) {
    if (tag.rebuilt == null) continue;
    if (!tag.closing) {
      open.push(tag);
      continue;
    }
    const openerIndex = open
      .map((candidate) => candidate.name)
      .lastIndexOf(tag.name);
    if (openerIndex >= 0) {
      pairs.set(open[openerIndex], tag);
      pairs.set(tag, open[openerIndex]);
      open.length = openerIndex;
    }
  }
  return pairs;
};

const restoreInline = (inline: Token, state: StateCore): boolean => {
  const pieces: (Token | StyledTag)[] = [];
  for (const child of inline.children ?? []) {
    if (child.type === 'text') {
      for (const piece of splitMarkedText(child.content)) {
        if ('tag' in piece) {
          pieces.push(piece.tag);
        } else {
          const text = new state.Token('text', '', 0);
          text.content = piece.text;
          text.level = child.level;
          pieces.push(text);
        }
      }
    } else {
      unmarkToken(child);
      pieces.push(child);
    }
  }
  const tags = pieces.filter(
    (piece): piece is StyledTag => !(piece instanceof state.Token)
  );
  const pairs = pairTags(tags);
  inline.children = pieces.map((piece) => {
    if (piece instanceof state.Token) return piece;
    const paired = pairs.has(piece);
    const token = new state.Token(paired ? 'html_inline' : 'text', '', 0);
    token.content = paired && piece.rebuilt != null ? piece.rebuilt : piece.raw;
    return token;
  });
  const first = pieces[0];
  const last = pieces[pieces.length - 1];
  return (
    first != null &&
    !(first instanceof state.Token) &&
    BLOCK_TAGS.has(first.name) &&
    pairs.get(first) === last
  );
};

const hideParagraphAround = (tokens: Token[], inlineIndex: number): void => {
  const before = tokens[inlineIndex - 1];
  const after = tokens[inlineIndex + 1];
  if (before?.type === 'paragraph_open' && after?.type === 'paragraph_close') {
    before.hidden = true;
    after.hidden = true;
  }
};

const restoreConnectorStyledTags = (state: StateCore): void => {
  if (!state.src.includes(MARK_START)) return;
  state.tokens.forEach((token, index) => {
    if (token.type !== 'inline') {
      unmarkToken(token);
      return;
    }
    if (restoreInline(token, state)) {
      hideParagraphAround(state.tokens, index);
    }
  });
};

const connectorStyledTagsPlugin = (md: MarkdownIt.MarkdownIt): void => {
  md.core.ruler.push('connector-styled-tags', restoreConnectorStyledTags);
};

export default connectorStyledTagsPlugin;
