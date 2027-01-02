import { createElement, memo, type ReactNode } from 'react';

// Anki fields can contain formatting. Parse in an inert fragment and build
// fresh React nodes. Never mount a parsed node or copy attributes, URLs or CSS.
const inline = new Set([
  'ruby',
  'rt',
  'rp',
  'rb',
  'rtc',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'del',
  'sub',
  'sup',
  'code',
  'kbd',
  'mark',
  'small',
  'bdi',
]);
const omit = new Set([
  'script',
  'style',
  'noscript',
  'svg',
  'math',
  'template',
  'object',
  'iframe',
  'audio',
  'video',
  'canvas',
  'form',
  'button',
  'select',
  'textarea',
]);

function readNodes(parent: ParentNode, level = 0): ReactNode {
  if (level >= 32) return null;
  return Array.from(parent.childNodes, (node, key) => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (!(node instanceof Element)) return null;
    const tag = node.localName;
    if (omit.has(tag)) return null;
    if (tag === 'br') return <br key={key} />;
    const children = readNodes(node, level + 1);
    if (inline.has(tag)) return createElement(tag, { key }, children);
    if (tag === 'p' || tag === 'li' || tag === 'div') {
      return (
        <span key={key}>
          {children}
          <br />
        </span>
      );
    }
    return children;
  });
}

// Keep comparisons and generic types literal. Only an opening tag with a
// closing partner, or a void element such as <br>, needs HTML parsing.
// This is a text preservation step, never the sanitizer.
function protectLiteralAngles(text: string): string {
  const closing = new Set(
    Array.from(text.matchAll(/<\/([a-z][\w-]*)\s*>/gi), (m) => m[1])
  );
  const paired = new Set(Array.from(closing, (tag) => tag.toLowerCase()));
  return text.replace(
    /<([a-z][\w-]*)/gi,
    (open, tag: string, index: number) => {
      const after = text[index + open.length];
      // Type arguments can share an HTML name, as in List<Input> or
      // <i>List<I></i>. Resolve them before matching void or paired tags.
      if (
        /^[A-Z]/.test(tag) &&
        !/^(br|hr|wbr)$/i.test(tag) &&
        !closing.has(tag) &&
        /[\w$]/.test(text[index - 1] ?? '') &&
        after === '>'
      ) {
        return '&lt;' + tag;
      }
      if (
        /^(br|hr|img|input|link|meta|source|embed|wbr)$/i.test(tag) &&
        after &&
        /[\s/>]/.test(after)
      )
        return open;
      if (
        paired.has(tag.toLowerCase()) &&
        after &&
        /[\s>]/.test(after) &&
        !/^\s+[&|]/.test(text.slice(index + open.length))
      )
        return open;
      return '&lt;' + tag;
    }
  );
}

const CardText = memo(function CardText({ text }: { text: string }) {
  if (
    typeof document === 'undefined' ||
    (!text.includes('<') && !text.includes('&'))
  )
    return text;
  const template = document.createElement('template');
  template.innerHTML = protectLiteralAngles(text);
  return readNodes(template.content);
});

export default CardText;
