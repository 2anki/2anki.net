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

const CARD_SAFE_TAGS =
  'ruby|rt|rp|rb|details|summary|br|b|strong|i|em|u|s|code|sub|sup|mark|small';
const ESCAPED_CARD_SAFE_TAG_RE = new RegExp(
  `&lt;(/?(?:${CARD_SAFE_TAGS}))&gt;`,
  'gi'
);

const restoreCardSafeTags = (html: string): string =>
  html.replace(ESCAPED_CARD_SAFE_TAG_RE, '<$1>');

// markdown-it runs with html:false, so a raw <img> in a document arrives as
// escaped text and Anki shows the base64 of an inline image as a wall of
// characters (#4403). Rebuild the tag from src and alt only; every other
// attribute (event handlers included) stays dropped.
const ESCAPED_IMG_RE = /&lt;img\b([^&]*?(?:&(?!gt;)[^&]*?)*)\/?&gt;/gi;
const IMAGE_SRC_SCHEME_RE = /^(?:data:image\/|https?:\/\/|[^:]*$)/i;

const decodeAttributeEntities = (text: string): string =>
  text
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');

const SRC_ATTRIBUTE_RE = /\bsrc=(?:"([^"]*)"|'([^']*)')/i;
const ALT_ATTRIBUTE_RE = /\balt=(?:"([^"]*)"|'([^']*)')/i;

const attributeValue = (attributes: string, re: RegExp): string | null => {
  const match = re.exec(attributes);
  if (!match) return null;
  return match[1] ?? match[2] ?? '';
};

const restoreEscapedImages = (html: string): string =>
  html.replace(ESCAPED_IMG_RE, (whole, rawAttributes: string) => {
    const attributes = decodeAttributeEntities(rawAttributes);
    const src = attributeValue(attributes, SRC_ATTRIBUTE_RE);
    if (!src || !IMAGE_SRC_SCHEME_RE.test(src)) return whole;
    const alt = attributeValue(attributes, ALT_ATTRIBUTE_RE);
    const altAttribute =
      alt == null ? '' : ` alt="${alt.replaceAll('"', '&quot;')}"`;
    return `<img src="${src.replaceAll('"', '&quot;')}"${altAttribute}>`;
  });

const CODE_ELEMENT_RE = /(<code\b[^>]*>[\s\S]*?<\/code>)/gi;
const ESCAPED_STYLED_TAG_RE =
  /&lt;(\/?)(div|p|span|pre)\b((?:[^&<]|&(?!(?:lt|gt);))*)&gt;/gi;

const restoreStyledTags = (html: string): string =>
  html
    .split(CODE_ELEMENT_RE)
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return segment.replace(
        ESCAPED_STYLED_TAG_RE,
        (whole, closing: string, name: string, rawAttributes: string) => {
          const tag = name.toLowerCase();
          if (closing) return rawAttributes.trim() ? whole : `</${tag}>`;
          if (rawAttributes && !/^\s/.test(rawAttributes)) return whole;
          const attributes = decodeAttributeEntities(rawAttributes);
          const sanitized = sanitizeCardHtml(`<${tag}${attributes}></${tag}>`);
          const openingTag = new RegExp(`^<${tag}(?:\\s[^>]*)?>`);
          return openingTag.exec(sanitized)?.[0] ?? whole;
        }
      );
    })
    .join('');

export const markdownToHTML = (
  html: string,
  trimWhitespace: boolean = false
) => {
  const stripped = html.replace(ASIDE_TAG_RE, '');
  const input = trimWhitespace ? stripped.trim() : stripped;
  return restoreEscapedImages(
    restoreCardSafeTags(
      restoreStyledTags(md.render(isolateTablesFromText(input)))
    )
  );
};

export const markdownToInlineHTML = (text: string) =>
  restoreEscapedImages(
    restoreCardSafeTags(restoreStyledTags(md.renderInline(text)))
  );
