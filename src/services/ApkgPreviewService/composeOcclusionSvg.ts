import { findImgTagClose, findImgTagStart } from '../../lib/anki/imgTags';
import {
  OcclusionEllipse,
  OcclusionPolygon,
  OcclusionRect,
  OcclusionShape,
} from './parseOcclusionField';

const MASK_FILL = '#ffeba2';
const MASK_STROKE = '#e6a900';

function lastQuotedSourceIn(
  imageField: string,
  tagStart: number,
  tagEnd: number
): string | null {
  const sourceAttribute = /\bsrc="/gi;
  const tagText = imageField.slice(tagStart, tagEnd);
  const valueStarts: number[] = [];
  for (
    let attribute = sourceAttribute.exec(tagText);
    attribute !== null;
    attribute = sourceAttribute.exec(tagText)
  ) {
    valueStarts.push(tagStart + attribute.index + attribute[0].length);
  }
  for (const valueStart of valueStarts.reverse()) {
    const valueEnd = imageField.indexOf('"', valueStart);
    if (valueEnd > valueStart) {
      return imageField.slice(valueStart, valueEnd);
    }
  }
  return null;
}

function extractImageSource(imageField: string): string | null {
  let tagStart = findImgTagStart(imageField, 0);
  while (tagStart !== -1) {
    const close = findImgTagClose(imageField, tagStart);
    const tagEnd = close === -1 ? imageField.length : close;
    const source = lastQuotedSourceIn(imageField, tagStart, tagEnd);
    if (source !== null || close === -1) {
      return source;
    }
    tagStart = findImgTagStart(imageField, close + 1);
  }
  return null;
}

function escapeAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function rectShape(shape: OcclusionRect): string {
  return `<rect x="${shape.left}" y="${shape.top}" width="${shape.width}" height="${shape.height}" fill="${MASK_FILL}" stroke="${MASK_STROKE}" stroke-width="0.004" />`;
}

function ellipseShape(shape: OcclusionEllipse): string {
  const cx = shape.left + shape.rx;
  const cy = shape.top + shape.ry;
  return `<ellipse cx="${cx}" cy="${cy}" rx="${shape.rx}" ry="${shape.ry}" fill="${MASK_FILL}" stroke="${MASK_STROKE}" stroke-width="0.004" />`;
}

function polygonShape(shape: OcclusionPolygon): string {
  const points = shape.points.map((p) => `${p.x},${p.y}`).join(' ');
  return `<polygon points="${points}" fill="${MASK_FILL}" stroke="${MASK_STROKE}" stroke-width="0.004" />`;
}

function renderShape(shape: OcclusionShape): string {
  if (shape.kind === 'rect') return rectShape(shape);
  if (shape.kind === 'ellipse') return ellipseShape(shape);
  return polygonShape(shape);
}

export function composeOcclusionSvg(
  imageField: string,
  shapes: OcclusionShape[]
): string {
  const source = extractImageSource(imageField);
  if (source == null) return '';
  const masks = shapes.map(renderShape).join('');
  return (
    '<svg class="apkg-io-overlay" viewBox="0 0 1 1" preserveAspectRatio="none">' +
    `<image href="${escapeAttr(source)}" x="0" y="0" width="1" height="1" preserveAspectRatio="none" />` +
    `<g>${masks}</g>` +
    '</svg>'
  );
}
