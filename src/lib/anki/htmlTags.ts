export type ScannedTagName = 'img' | 'hr';

const TAG_OPENINGS: Readonly<Record<ScannedTagName, RegExp>> = {
  img: /<img\b/gi,
  hr: /<hr\b/gi,
};
const TAG_CLOSING = '>';

export interface HtmlTag {
  readonly start: number;
  readonly end: number;
}

export function findTagStart(
  html: string,
  tagName: ScannedTagName,
  from: number
): number {
  const opening = new RegExp(TAG_OPENINGS[tagName]);
  opening.lastIndex = from;
  return opening.exec(html)?.index ?? -1;
}

export function findTagClose(
  html: string,
  tagName: ScannedTagName,
  start: number
): number {
  return html.indexOf(TAG_CLOSING, start + '<'.length + tagName.length);
}

export function findTag(
  html: string,
  tagName: ScannedTagName,
  from: number
): HtmlTag | null {
  const start = findTagStart(html, tagName, from);
  if (start === -1) {
    return null;
  }
  const close = findTagClose(html, tagName, start);
  if (close === -1) {
    return null;
  }
  return { start, end: close + 1 };
}
