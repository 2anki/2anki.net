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
  const markup = new Set<number>();
  const pending = new Map<string, { tags: number[]; types: number[] }>();
  for (const match of text.matchAll(/<(\/?)([a-z][\w-]*)(?=[\s/>])/gi)) {
    const [token, slash, name] = match;
    const tag = name.toLowerCase();
    const index = match.index;
    const stack = pending.get(tag) ?? { tags: [], types: [] };
    if (slash) {
      // Prefer an actual opener to a possible type argument. For example,
      // <I>List<I></i> has just one formatting pair, regardless of case.
      const start = stack.tags.pop() ?? stack.types.pop();
      if (start != null) markup.add(start);
      continue;
    }
    const suffix = text.slice(index + token.length);
    if (/^\s+[&|]/.test(suffix)) continue;
    const followsWord = /[\w$]/.test(text[index - 1] ?? '');
    const typeArgument =
      /^[A-Z]/.test(name) && followsWord && suffix.startsWith('>');
    if (
      /^(br|hr|wbr)$/.test(tag) ||
      (!typeArgument && /^(img|input|link|meta|source|embed)$/.test(tag))
    ) {
      markup.add(index);
      continue;
    }
    // Infer omitted ends only from a sibling or a suitable parent.
    // A bare <p> can itself be a flashcard answer, and <P> inside code
    // can be a type argument. Keep openers available for explicit closes.
    if (
      !typeArgument &&
      /^(p|li|rt|rp|rb|rtc)$/.test(tag) &&
      !pending.get('code')?.tags.length &&
      !pending.get('kbd')?.tags.length &&
      /^(?:\s*>|\s+[\w:.-]+\s*=)/.test(suffix)
    ) {
      const previous = stack.tags[stack.tags.length - 1];
      let parent = pending.get('ruby')?.tags.length;
      if (tag === 'p') parent = pending.get('div')?.tags.length;
      if (tag === 'li')
        parent =
          pending.get('ul')?.tags.length || pending.get('ol')?.tags.length;
      if (previous != null) markup.add(previous);
      if (previous != null || parent) markup.add(index);
    }
    (typeArgument ? stack.types : stack.tags).push(index);
    pending.set(tag, stack);
  }
  return text.replace(/<(?=[a-z])/gi, (_, index: number) =>
    markup.has(index) ? '<' : '&lt;'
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
