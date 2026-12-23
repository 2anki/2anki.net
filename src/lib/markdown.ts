import * as cheerio from 'cheerio';
import { isTag } from 'domhandler';
import MarkdownIt from 'markdown-it';
import { sanitizeCardHtml } from '../services/ApkgPreviewService/sanitize';
import taskListsPlugin from './markdown/taskLists';
import { isolateTablesFromText } from './markdown/isolateTables';

const md = new MarkdownIt({
  html: false,
  breaks: true,
  linkify: false,
  xhtmlOut: true,
}).use(taskListsPlugin);

const ASIDE_TAG_RE = /^<\/?aside[^>]*>\s*$/gim;

const CARD_SAFE_TAGS = new Set([
  'ruby',
  'rt',
  'rp',
  'rb',
  'details',
  'summary',
  'br',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'code',
  'sub',
  'sup',
  'mark',
  'small',
]);
const STYLED_TAGS = new Set(['div', 'p', 'span', 'pre']);

const RENDERED_ELEMENTS = new Set([
  ...CARD_SAFE_TAGS,
  ...STYLED_TAGS,
  'a',
  'blockquote',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'img',
  'input',
  'li',
  'ol',
  'table',
  'tbody',
  'td',
  'th',
  'thead',
  'tr',
  'ul',
]);

const TAG_IN_TEXT_RE = /<(\/?)([a-z][a-z0-9]*)(?![a-z0-9])([^<>]*)>/gi;
const MARKUP_IN_ATTRIBUTE_RE = /[<>]|&(?:lt|gt|#0*6[02]|#x0*3[ce])/i;

const IMAGE_SRC_SCHEME_RE = /^(?:data:image\/|https?:\/\/|[^:]*$)/i;
const SRC_ATTRIBUTE_RE = /\bsrc=(?:"([^"]*)"|'([^']*)')/i;
const ALT_ATTRIBUTE_RE = /\balt=(?:"([^"]*)"|'([^']*)')/i;

const attributeValue = (attributes: string, re: RegExp): string | null => {
  const match = re.exec(attributes);
  if (!match) return null;
  return match[1] ?? match[2] ?? '';
};

const quoteAttribute = (value: string): string =>
  `"${value.replaceAll('"', '&quot;')}"`;

// markdown-it runs with html:false, so a raw <img> in a document arrives as
// text and Anki shows the base64 of an inline image as a wall of characters
// (#4403). Rebuild the tag from src and alt only.
const rebuildImage = (attributes: string): string | null => {
  const src = attributeValue(attributes, SRC_ATTRIBUTE_RE);
  if (!src || !IMAGE_SRC_SCHEME_RE.test(src)) return null;
  const alt = attributeValue(attributes, ALT_ATTRIBUTE_RE);
  const altAttribute = alt == null ? '' : ` alt=${quoteAttribute(alt)}`;
  return `<img src=${quoteAttribute(src)}${altAttribute}>`;
};

const rebuildStyledTag = (
  closing: boolean,
  tag: string,
  attributes: string
): string | null => {
  if (closing) return attributes.trim() ? null : `</${tag}>`;
  if (attributes && !/^\s/.test(attributes)) return null;
  const sanitized = sanitizeCardHtml(`<${tag}${attributes}></${tag}>`);
  const openingTag = new RegExp(`^<${tag}(?:\\s[^>]*)?>`);
  return openingTag.exec(sanitized)?.[0] ?? null;
};

const rebuildAllowedTag = (match: RegExpExecArray): string | null => {
  const [whole, closingSlash, rawName, attributes] = match;
  const closing = closingSlash === '/';
  const tag = rawName.toLowerCase();
  if (MARKUP_IN_ATTRIBUTE_RE.test(attributes)) return null;
  if (CARD_SAFE_TAGS.has(tag) && attributes === '') return whole;
  if (STYLED_TAGS.has(tag)) return rebuildStyledTag(closing, tag, attributes);
  if (tag === 'img' && !closing) {
    return rebuildImage(attributes.replace(/\/$/, ''));
  }
  return null;
};

const renderTextWithAllowedTags = (text: string): string => {
  const { escapeHtml } = md.utils;
  let html = '';
  let cursor = 0;
  for (const match of text.matchAll(TAG_IN_TEXT_RE)) {
    const rebuilt = rebuildAllowedTag(match);
    html += escapeHtml(text.slice(cursor, match.index));
    html += rebuilt ?? escapeHtml(match[0]);
    cursor = match.index + match[0].length;
  }
  return html + escapeHtml(text.slice(cursor));
};

md.renderer.rules.text = (tokens, index) =>
  renderTextWithAllowedTags(tokens[index].content);

const hasUnexpectedMarkup = (html: string): boolean => {
  const $ = cheerio.load(html, null, false);
  return $('*')
    .toArray()
    .filter(isTag)
    .some(
      (element) =>
        !RENDERED_ELEMENTS.has(element.tagName.toLowerCase()) ||
        Object.keys(element.attribs).some((name) =>
          name.toLowerCase().startsWith('on')
        )
    );
};

const enforceCardSafeOutput = (html: string): string =>
  hasUnexpectedMarkup(html) ? sanitizeCardHtml(html) : html;

export const markdownToHTML = (
  html: string,
  trimWhitespace: boolean = false
) => {
  const stripped = html.replace(ASIDE_TAG_RE, '');
  const input = trimWhitespace ? stripped.trim() : stripped;
  return enforceCardSafeOutput(md.render(isolateTablesFromText(input)));
};

export const markdownToInlineHTML = (text: string) =>
  enforceCardSafeOutput(md.renderInline(text));
