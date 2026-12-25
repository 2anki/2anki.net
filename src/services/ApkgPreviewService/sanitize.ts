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
const SCRIPTABLE_CSS = /expression\(|(?:java|vb)script:|-moz-binding/i;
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

// Comment openers can sit inside strings or come from escapes, so no regex
// strip agrees with the browser on where a comment ends. Inline card styles
// never need comments, so a style that holds one is dropped whole.
const isScriptableStyle = (style: string): boolean => {
  const decoded = style
    .replace(CSS_NEWLINE, () => '\n')
    .replace(CSS_ESCAPE, decodeCssEscape);
  // URL parsers drop tabs and newlines anywhere in a scheme, so the scheme
  // check runs on the value with that noise removed.
  return (
    decoded.includes('/*') || SCRIPTABLE_CSS.test(withoutUrlNoise(decoded))
  );
};

const isUnsafeAttribute = (
  tagName: string,
  name: string,
  value: string
): boolean => {
  if (name === 'style') {
    return value.length > MAX_STYLE_LENGTH || isScriptableStyle(value);
  }
  return (
    IMAGE_SOURCE_TAGS.has(tagName) &&
    IMAGE_SOURCE_ATTRIBUTES.has(name) &&
    isNonImageDataUri(value)
  );
};

const dropUnsafeAttributes: sanitizeHtml.Transformer = (tagName, attribs) => ({
  tagName,
  attribs: Object.fromEntries(
    Object.entries(attribs).filter(
      ([name, value]) => !isUnsafeAttribute(tagName, name, value)
    )
  ),
});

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
