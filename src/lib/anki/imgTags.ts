const IMG_TAG_OPENING = /<img\b/gi;
const IMG_TAG_OPENING_LENGTH = '<img'.length;
const IMG_TAG_CLOSING = '>';

export interface ImgTag {
  readonly start: number;
  readonly end: number;
}

export function findImgTagStart(html: string, from: number): number {
  const opening = new RegExp(IMG_TAG_OPENING);
  opening.lastIndex = from;
  return opening.exec(html)?.index ?? -1;
}

export function findImgTagClose(html: string, start: number): number {
  return html.indexOf(IMG_TAG_CLOSING, start + IMG_TAG_OPENING_LENGTH);
}

export function findImgTag(html: string, from: number): ImgTag | null {
  const start = findImgTagStart(html, from);
  if (start === -1) {
    return null;
  }
  const close = findImgTagClose(html, start);
  if (close === -1) {
    return null;
  }
  return { start, end: close + 1 };
}
