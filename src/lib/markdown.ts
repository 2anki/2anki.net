import * as cheerio from 'cheerio';
import { type AnyNode, type Element, isTag } from 'domhandler';
import MarkdownIt, { type Env } from 'markdown-it';
import { sanitizeCardHtml } from '../services/ApkgPreviewService/sanitize';
import { refuseHtmlTooLargeToParse } from './parser/htmlTooLargeToParse';
import connectorStyledTagsPlugin from './markdown/connectorStyledTags';
import taskListsPlugin from './markdown/taskLists';
import { isolateTablesFromText } from './markdown/isolateTables';

const md = new MarkdownIt({
  html: false,
  breaks: true,
  linkify: false,
  xhtmlOut: true,
})
  .use(taskListsPlugin)
  .use(connectorStyledTagsPlugin);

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

const RENDERED_ELEMENTS = new Set([
  ...CARD_SAFE_TAGS,
  'div',
  'p',
  'span',
  'pre',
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
  `"${value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"`;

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

const rebuildAllowedTag = (match: RegExpExecArray): string | null => {
  const [whole, closingSlash, rawName, attributes] = match;
  const closing = closingSlash === '/';
  const tag = rawName.toLowerCase();
  if (MARKUP_IN_ATTRIBUTE_RE.test(attributes)) return null;
  if (CARD_SAFE_TAGS.has(tag) && attributes === '') return whole;
  if (tag === 'img' && !closing) {
    return rebuildImage(attributes.replace(/\/$/, ''));
  }
  return null;
};

const MAX_ELEMENTS_OPENED_FROM_TEXT = 512;
const MAX_UNMATCHED_CLOSERS_FROM_TEXT = 512;
const VOID_TAGS = new Set(['br', 'img']);
const TYPED_TAG_BUDGET = Symbol('typedTagBudget');

class TypedTagBudget {
  private elementsOpened = 0;
  private unmatchedClosersKept = 0;
  private openerRefused = false;
  private readonly openElementsByName = new Map<string, number>();

  allows(match: RegExpExecArray): boolean {
    const name = match[2].toLowerCase();
    if (VOID_TAGS.has(name)) return true;
    if (match[1] === '/') return this.closes(name);
    if (this.elementsOpened >= MAX_ELEMENTS_OPENED_FROM_TEXT) {
      this.openerRefused = true;
      return false;
    }
    this.elementsOpened += 1;
    this.openElementsByName.set(name, this.openCount(name) + 1);
    return true;
  }

  private closes(name: string): boolean {
    const open = this.openCount(name);
    if (open > 0) {
      this.openElementsByName.set(name, open - 1);
      return true;
    }
    if (
      this.openerRefused ||
      this.unmatchedClosersKept >= MAX_UNMATCHED_CLOSERS_FROM_TEXT
    ) {
      return false;
    }
    this.unmatchedClosersKept += 1;
    return true;
  }

  private openCount(name: string): number {
    return this.openElementsByName.get(name) ?? 0;
  }
}

const newRenderEnv = (): Env => ({
  [TYPED_TAG_BUDGET]: new TypedTagBudget(),
});

const typedTagBudgetOf = (env: Env | undefined): TypedTagBudget => {
  const budget = env?.[TYPED_TAG_BUDGET];
  if (budget instanceof TypedTagBudget) return budget;
  throw new TypeError('markdown render env is missing its typed tag budget');
};

const renderTextWithAllowedTags = (
  text: string,
  budget: TypedTagBudget
): string => {
  const { escapeHtml } = md.utils;
  let html = '';
  let cursor = 0;
  for (const match of text.matchAll(TAG_IN_TEXT_RE)) {
    const allowedTag = rebuildAllowedTag(match);
    const rebuilt =
      allowedTag != null && budget.allows(match) ? allowedTag : null;
    html += escapeHtml(text.slice(cursor, match.index));
    html += rebuilt ?? escapeHtml(match[0]);
    cursor = match.index + match[0].length;
  }
  return html + escapeHtml(text.slice(cursor));
};

md.renderer.rules.text = (tokens, index, _options, env) =>
  renderTextWithAllowedTags(tokens[index].content, typedTagBudgetOf(env));

const PARSER_WRAPPERS = new Set(['html', 'head', 'body']);

const isUnexpectedElement = (element: Element): boolean => {
  const name = element.tagName.toLowerCase();
  const attributes = Object.keys(element.attribs);
  if (PARSER_WRAPPERS.has(name)) return attributes.length > 0;
  return (
    !RENDERED_ELEMENTS.has(name) ||
    attributes.some((attribute) => attribute.toLowerCase().startsWith('on'))
  );
};

const hasUnexpectedMarkup = (html: string): boolean => {
  refuseHtmlTooLargeToParse(html);
  const pending: AnyNode[] = [cheerio.load(html).root()[0]];
  let node = pending.pop();
  while (node != null) {
    if (isTag(node) && isUnexpectedElement(node)) return true;
    if ('children' in node) {
      for (const child of node.children) pending.push(child);
    }
    node = pending.pop();
  }
  return false;
};

const enforceCardSafeOutput = (html: string): string =>
  hasUnexpectedMarkup(html) ? sanitizeCardHtml(html) : html;

export const markdownToHTML = (
  html: string,
  trimWhitespace: boolean = false
) => {
  const stripped = html.replace(ASIDE_TAG_RE, '');
  const input = trimWhitespace ? stripped.trim() : stripped;
  const env = newRenderEnv();
  return enforceCardSafeOutput(md.render(isolateTablesFromText(input), env));
};

export const markdownToInlineHTML = (text: string) => {
  const env = newRenderEnv();
  return enforceCardSafeOutput(md.renderInline(text, env));
};
