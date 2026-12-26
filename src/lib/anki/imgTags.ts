import { findTag, findTagClose, findTagStart, HtmlTag } from './htmlTags';

export type ImgTag = HtmlTag;

export function findImgTagStart(html: string, from: number): number {
  return findTagStart(html, 'img', from);
}

export function findImgTagClose(html: string, start: number): number {
  return findTagClose(html, 'img', start);
}

export function findImgTag(html: string, from: number): ImgTag | null {
  return findTag(html, 'img', from);
}
