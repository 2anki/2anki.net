const CLASSIFIED_LINE_CHARS = 300;
const CLASSIFIED_LINES = 2000;

const LINE_SHAPES = [
  ['heading', /^#{1,6}(\s|$)/],
  ['accepted', / - | = |\t/],
  ['qa_label', /^(?:q|a|question|answer)\s*(?:\d+\s*)?[:.)]/i],
  ['numbered', /^\(?\d{1,3}[.)]\s*\S/],
  ['bullet', /^[-*•]\s*\S/],
  ['colon', /^[^:]{1,80}:\s*\S/],
  ['arrow_or_pipe', /->|=>|→|\|/],
  ['dash', /\S\s{0,3}[–—]\s{0,3}\S|\S -\S|\S- \S/],
  ['question', /\?$/],
] as const;

type LineShape = (typeof LINE_SHAPES)[number][0] | 'prose';

export interface PlainTextLineShape {
  text_line_shape: LineShape | 'empty';
  text_line_count_bucket: string;
}

function shapeOf(line: string): LineShape {
  const prefix = line.slice(0, CLASSIFIED_LINE_CHARS);
  const match = LINE_SHAPES.find(([, pattern]) => pattern.test(prefix));
  return match == null ? 'prose' : match[0];
}

function lineCountBucket(count: number): string {
  if (count <= 1) return String(count);
  if (count < 10) return '2-9';
  if (count < 50) return '10-49';
  if (count < 200) return '50-199';
  return '200+';
}

const SHAPE_ORDER: readonly LineShape[] = [
  ...LINE_SHAPES.map(([shape]) => shape),
  'prose',
];

export function plainTextLineShape(text: string): PlainTextLineShape {
  const lines = text
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return { text_line_shape: 'empty', text_line_count_bucket: '0' };
  }
  const counts = new Map<LineShape, number>();
  for (const line of lines.slice(0, CLASSIFIED_LINES)) {
    const shape = shapeOf(line);
    counts.set(shape, (counts.get(shape) ?? 0) + 1);
  }
  let common: LineShape = 'prose';
  let commonCount = 0;
  for (const shape of SHAPE_ORDER) {
    const count = counts.get(shape) ?? 0;
    if (count > commonCount) {
      common = shape;
      commonCount = count;
    }
  }
  return {
    text_line_shape: common,
    text_line_count_bucket: lineCountBucket(lines.length),
  };
}
