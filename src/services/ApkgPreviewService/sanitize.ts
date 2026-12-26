import sanitizeHtml from 'sanitize-html';

const ALLOWED_TAGS = [
  'a',
  'article',
  'b',
  'blockquote',
  'br',
  'code',
  'details',
  'div',
  'em',
  'figcaption',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'li',
  'mark',
  'ol',
  'p',
  'pre',
  'ruby',
  'rt',
  'rp',
  'rb',
  's',
  'section',
  'small',
  'span',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
  'svg',
  'g',
  'image',
  'rect',
  'ellipse',
  'polygon',
];

const ALLOWED_ATTRS: sanitizeHtml.IOptions['allowedAttributes'] = {
  '*': ['class', 'style', 'dir', 'lang'],
  a: ['href', 'target', 'rel'],
  details: ['open'],
  img: ['src', 'alt', 'width', 'height', 'loading'],
  audio: ['src', 'controls', 'preload'],
  video: ['src', 'controls', 'preload', 'poster', 'width', 'height'],
  source: ['src', 'type'],
  td: ['colspan', 'rowspan'],
  th: ['colspan', 'rowspan', 'scope'],
  svg: ['class', 'viewBox', 'preserveAspectRatio', 'xmlns'],
  image: ['href', 'src', 'x', 'y', 'width', 'height', 'preserveAspectRatio'],
  rect: ['x', 'y', 'width', 'height', 'fill', 'stroke', 'stroke-width'],
  ellipse: ['cx', 'cy', 'rx', 'ry', 'fill', 'stroke', 'stroke-width'],
  polygon: ['points', 'fill', 'stroke', 'stroke-width'],
};

// The print path renders every card into one headless-Chrome page that runs
// no deck scripts, so it can afford what the shared surfaces cannot:
// - `id` attributes, so the deck's own `#popup { display: none }`-style rules
//   keep its interactive chrome hidden the way Anki shows the card before
//   any click;
// - dropping <button> with its label. Without the template's scripts a button
//   does nothing, and its label (`×`, "Reveal Next") is not card content.
const PRINT_ALLOWED_ATTRS: sanitizeHtml.IOptions['allowedAttributes'] = {
  ...ALLOWED_ATTRS,
  '*': ['class', 'style', 'dir', 'lang', 'id'],
};
// sanitize-html's own default list plus <button>. `xmp` must stay: dropping
// it from the list re-emits its raw text unescaped.
const PRINT_NON_TEXT_TAGS = [
  'script',
  'style',
  'textarea',
  'option',
  'xmp',
  'button',
];

// Same reasoning as dropping <button>: the popup's "open" control is an anchor
// with no destination whose only text is `↪`, and without scripts it does
// nothing. Only that glyph goes, however deep it sits inside such an anchor;
// the anchor itself, its words and images, and real links print as before.
const POPUP_OPEN_GLYPH = '↪';

const printPopupGlyphFilter = (): sanitizeHtml.IOptions => {
  const openAnchorsLackHref: boolean[] = [];
  let anchorsWithoutHrefOpen = 0;
  return {
    onOpenTag: (name, attribs) => {
      if (name !== 'a') return;
      const lacksHref = (attribs.href ?? '').trim() === '';
      openAnchorsLackHref.push(lacksHref);
      if (lacksHref) anchorsWithoutHrefOpen++;
    },
    onCloseTag: (name) => {
      if (name !== 'a') return;
      if (openAnchorsLackHref.pop()) anchorsWithoutHrefOpen--;
    },
    textFilter: (text) =>
      anchorsWithoutHrefOpen > 0 && text.trim() === POPUP_OPEN_GLYPH
        ? ''
        : text,
  };
};

const IMAGE_SOURCE_TAGS = new Set(['img', 'image']);
const IMAGE_SOURCE_ATTRIBUTES = new Set(['src', 'href']);
const DATA_URI = /^data:/i;
const IMAGE_DATA_URI = /^data:image\//i;
const MAX_STYLE_LENGTH = 102_400;
const CSS_NEWLINE = /\r\n|[\r\f]/g;
const CSS_ESCAPE = /\\(?:([0-9a-f]{1,6})[ \t\n]?|(\n)|([\s\S]))/gi;
const SCRIPTABLE_CSS =
  /expression\(|(?:java|vb)script:|-moz-binding|(?<!-)(?:-ms-)?behavior\s*:|@import/i;
const NON_ASCII = /[^\p{ASCII}]/u;
const HIGHEST_CODE_POINT = 0x10ffff;
const LAST_URL_NOISE_CODE_POINT = 0x20;

const withoutUrlNoise = (value: string): string =>
  [...value]
    .filter(
      (character) => (character.codePointAt(0) ?? 0) > LAST_URL_NOISE_CODE_POINT
    )
    .join('');

const isNonImageDataUri = (value: string): boolean => {
  const compact = withoutUrlNoise(value);
  return DATA_URI.test(compact) && !IMAGE_DATA_URI.test(compact);
};

const decodeCssHexEscape = (hex: string): string => {
  const codePoint = Number.parseInt(hex, 16);
  const isSurrogate = codePoint >= 0xd800 && codePoint <= 0xdfff;
  if (codePoint === 0 || isSurrogate || codePoint > HIGHEST_CODE_POINT) {
    return '\uFFFD';
  }
  return String.fromCodePoint(codePoint);
};

// One pass, as the browser reads it, so an escaped backslash is consumed as
// a pair and cannot make the next character look like an escape.
const decodeCssEscape = (
  _escape: string,
  hex: string | undefined,
  lineContinuation: string | undefined,
  character: string | undefined
): string => {
  if (hex != null) return decodeCssHexEscape(hex);
  if (lineContinuation != null) return '';
  return character ?? '';
};

const CSS_QUOTES = new Set(['"', "'"]);
const CSS_STRING_ENDING_NEWLINES = new Set(['\n', '\r', '\f']);

const cssEscapeLength = (style: string, backslashAt: number): number =>
  style.startsWith('\r\n', backslashAt + 1) ? 3 : 2;

// One linear pass, as the browser tokenizes: escapes and strings are skipped
// so a `/*` inside them is not taken for a comment, and each comment becomes
// a space so the text around it cannot join into a new token.
const withoutCssComments = (style: string): string => {
  const kept: string[] = [];
  let openQuote: string | null = null;
  let index = 0;
  while (index < style.length) {
    const character = style[index];
    if (character === '\\') {
      const escapeLength = cssEscapeLength(style, index);
      kept.push(style.slice(index, index + escapeLength));
      index += escapeLength;
    } else if (openQuote != null) {
      if (
        character === openQuote ||
        CSS_STRING_ENDING_NEWLINES.has(character)
      ) {
        openQuote = null;
      }
      kept.push(character);
      index++;
    } else if (character === '/' && style[index + 1] === '*') {
      const commentEnd = style.indexOf('*/', index + 2);
      kept.push(' ');
      index = commentEnd === -1 ? style.length : commentEnd + 2;
    } else {
      if (CSS_QUOTES.has(character)) openQuote = character;
      kept.push(character);
      index++;
    }
  }
  return kept.join('');
};

// The check runs on the comment-free text and that same text is what the card
// keeps. A `/*` still left (inside a string, or built from an escape) means
// the browser and this scan could disagree, so the style is dropped whole.
const decodeCss = (value: string): string =>
  value.replace(CSS_NEWLINE, () => '\n').replace(CSS_ESCAPE, decodeCssEscape);

// URL parsers drop tabs and newlines anywhere in a scheme, so the scheme
// check runs on the value with that noise removed. Escapes are already
// decoded, so string boundaries cannot be trusted: any `/*` refuses.
const hasScriptableForm = (form: string): boolean =>
  form.includes('/*') || SCRIPTABLE_CSS.test(withoutUrlNoise(form));

const isScriptableStyle = (style: string): boolean => {
  const decoded = decodeCss(style);
  if (hasScriptableForm(decoded)) return true;
  if (!NON_ASCII.test(decoded)) return false;
  // NFKC catches fullwidth and other confusable spellings, including a
  // fullwidth backslash that only forms an escape once folded, so the folded
  // text is decoded and folded once more. Folding can grow a value up to
  // 18-fold, so an oversized result is refused rather than scanned.
  const normalized = decoded.normalize('NFKC');
  if (normalized.length > MAX_STYLE_LENGTH) return true;
  if (hasScriptableForm(normalized)) return true;
  const refolded = decodeCss(normalized).normalize('NFKC');
  if (refolded.length > MAX_STYLE_LENGTH) return true;
  return hasScriptableForm(refolded);
};

const safeStyle = (style: string): string | null => {
  if (style.length > MAX_STYLE_LENGTH) return null;
  const commentFree = withoutCssComments(style);
  return isScriptableStyle(commentFree) ? null : commentFree;
};

const isUnsafeImageSource = (
  tagName: string,
  name: string,
  value: string
): boolean =>
  IMAGE_SOURCE_TAGS.has(tagName) &&
  IMAGE_SOURCE_ATTRIBUTES.has(name) &&
  isNonImageDataUri(value);

const safeAttributeValue = (
  tagName: string,
  name: string,
  value: string
): string | null => {
  if (name === 'style') return safeStyle(value);
  return isUnsafeImageSource(tagName, name, value) ? null : value;
};

const dropUnsafeAttributes: sanitizeHtml.Transformer = (tagName, attribs) => {
  const safeAttribs: sanitizeHtml.Attributes = {};
  for (const [name, value] of Object.entries(attribs)) {
    const safeValue = safeAttributeValue(tagName, name, value);
    if (safeValue != null) safeAttribs[name] = safeValue;
  }
  return { tagName, attribs: safeAttribs };
};

export interface SanitizeCardOptions {
  print?: boolean;
}

export function sanitizeCardHtml(
  html: string,
  options: SanitizeCardOptions = {}
): string {
  return sanitizeHtml(html, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: options.print ? PRINT_ALLOWED_ATTRS : ALLOWED_ATTRS,
    nonTextTags: options.print ? PRINT_NON_TEXT_TAGS : undefined,
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: {
      img: ['http', 'https', 'data'],
      image: ['http', 'https', 'data'],
    },
    allowedSchemesAppliedToAttributes: ['href', 'src'],
    transformTags: { '*': dropUnsafeAttributes },
    disallowedTagsMode: 'discard',
    parser: { lowerCaseTags: true, lowerCaseAttributeNames: false },
    ...(options.print ? printPopupGlyphFilter() : {}),
  });
}

export function sanitizeCss(css: string): string {
  return (
    css
      .replace(/@import[^;]*;/gi, '')
      .replace(/expression\s*\(/gi, '')
      .replace(/javascript\s*:/gi, '')
      .replace(/<\/?style[^>]*>/gi, '')
      // The CSS is written into a <style> element. Stripping `</style>`
      // alone can be defeated (`</sty</style>le>` re-forms it), so escape
      // every `<` as the CSS escape `\3c ` — no HTML tag can survive.
      .replaceAll('<', String.raw`\3c `)
  );
}

const STYLE_BLOCK_REGEX = /<style\b[^>]*>([\s\S]*?)<\/style>/gi; // NOSONAR

// Card templates often carry their own <style> blocks (AnKing hides its
// Wikipedia popup this way). The HTML sanitizer drops them, so the print
// path lifts them out of the template and appends them to the note CSS.
export function extractTemplateStyles(template: string): string {
  const blocks: string[] = [];
  for (const match of template.matchAll(STYLE_BLOCK_REGEX)) {
    blocks.push(match[1]);
  }
  return blocks.join('\n');
}
