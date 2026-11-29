import * as cheerio from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import type { AnyNode, Element } from 'domhandler';

import type { InducedRule } from '../../../lib/parser/induction/candidateRules';
import {
  induceCardsFromDom,
  isBoldOnlyParagraph,
  sliceElementHtml,
} from '../../../lib/parser/induction/induceCardsFromDom';
import {
  answerWholeWordMarkerLength,
  answerWordMarkerLength,
  findInlineAnswerWordMarker,
  questionWordMarkerLength,
} from '../../../lib/parser/induction/questionMarkers';

export const MIN_QUESTION_ANSWER_PAIRS = 3;
export const MIN_QUESTION_SHARE = 0.25;
export const MIN_PAIRED_SHARE = 0.75;

const RECOGNISED_STRUCTURE =
  'details,summary,h1,h2,h3,h4,h5,h6,table,blockquote,code';
const CLOZE_DELETION = /\{\{c\d+::/;
const STRUCTURE_RULES: readonly InducedRule[] = [
  'bullets',
  'numbered',
  'guess',
];
const QUESTION_END = /[?？\u037e\u061f]$/;
const LETTER_LABEL = /^\*?\p{L}\s*(?:[:：]|[.)]\s)/u;
const BLANK_ANSWER_LINE = /^[\s_.…]+$/;
const MEDIA = 'img,svg,video,audio,object,embed,iframe';
const NOTE_ITEM_ID = /^(?:footnote|endnote)-/;
const LIST_TAGS = new Set(['ol', 'ul']);
const LEADING_BREAKS = /^(?:\s*<br\s*\/?>)+/i;
const TRAILING_BREAKS = /(?:<br\s*\/?>\s*)+$/i;

interface Unit {
  element: Element;
  list: Element | null;
  text: string;
  hasContent: boolean;
  isNote: boolean;
}

type Classified =
  | { kind: 'inline'; front: string; back: string }
  | { kind: 'question'; front: string; needsAnswerMarker: boolean }
  | { kind: 'other' };

interface Rendered {
  html: string;
  list: Element | null;
}

type Segment =
  | { kind: 'pair'; front: string; back: Rendered[] }
  | { kind: 'leftover'; unit: Unit };

function tagOf(node: AnyNode): string {
  return node.type === 'tag' ? (node as Element).name.toLowerCase() : '';
}

function plainText(dom: CheerioAPI, node: AnyNode): string {
  return dom(node).text().replaceAll(' ', ' ');
}

function toUnit(dom: CheerioAPI, element: Element, list: Element | null): Unit {
  const text = plainText(dom, element);
  return {
    element,
    list,
    text,
    hasContent: text.trim().length > 0 || dom(element).find(MEDIA).length > 0,
    isNote: list != null && NOTE_ITEM_ID.test(dom(element).attr('id') ?? ''),
  };
}

function readUnits(dom: CheerioAPI): Unit[] | null {
  const units: Unit[] = [];
  for (const node of dom('body').contents().toArray()) {
    if (node.type === 'text') {
      if (plainText(dom, node).trim().length > 0) return null;
      continue;
    }
    if (node.type !== 'tag') continue;
    const element = node as Element;
    if (!LIST_TAGS.has(tagOf(element))) {
      units.push(toUnit(dom, element, null));
      continue;
    }
    for (const item of dom(element).children().toArray()) {
      if (tagOf(item) !== 'li') return null;
      units.push(toUnit(dom, item, element));
    }
  }
  return units;
}

function hasRecognisedStructure(dom: CheerioAPI, units: Unit[]): boolean {
  if (dom(RECOGNISED_STRUCTURE).length > 0) return true;
  if (CLOZE_DELETION.test(dom('body').text())) return true;
  if (STRUCTURE_RULES.some((rule) => induceCardsFromDom(dom, rule).length > 0))
    return true;
  const firstWithContent = units.findIndex((unit) => unit.hasContent);
  return units.some(
    (unit, index) =>
      index !== firstWithContent && isBoldOnlyParagraph(dom, unit.element)
  );
}

function wrapLike(element: Element, inner: string): string {
  return `<${tagOf(element)}>${inner}</${tagOf(element)}>`;
}

function fragmentElement(dom: CheerioAPI, nodes: AnyNode[]): Element {
  const holder = dom('<p></p>');
  holder.append(dom(nodes).clone());
  return holder.get(0) as Element;
}

function trimBreaks(html: string): string {
  return html.replace(LEADING_BREAKS, '').replace(TRAILING_BREAKS, '').trim();
}

function lineTexts(dom: CheerioAPI, nodes: AnyNode[]): string[] {
  const lines = [''];
  for (const node of nodes) {
    if (tagOf(node) === 'br') {
      lines.push('');
    } else {
      lines[lines.length - 1] += plainText(dom, node);
    }
  }
  return lines.map((line) => line.trim()).filter((line) => line.length > 0);
}

function classifyInlineMarkers(
  dom: CheerioAPI,
  unit: Unit,
  markerLength: number
): Classified | null {
  if (dom(unit.element).find(MEDIA).length > 0) return null;
  const answer = findInlineAnswerWordMarker(unit.text, markerLength);
  if (answer == null) return null;
  if (unit.text.slice(markerLength, answer.start).trim().length === 0)
    return null;
  if (unit.text.slice(answer.end).trim().length === 0) return null;
  return {
    kind: 'inline',
    front: trimBreaks(
      sliceElementHtml(dom, unit.element, markerLength, answer.start)
    ),
    back: trimBreaks(
      sliceElementHtml(dom, unit.element, answer.end, unit.text.length)
    ),
  };
}

function classifyLineBreak(
  dom: CheerioAPI,
  unit: Unit,
  markerLength: number
): Classified | null {
  const children = dom(unit.element).contents().toArray();
  const breakIndex = children.findIndex((node) => tagOf(node) === 'br');
  if (breakIndex <= 0) return null;
  const questionNodes = children.slice(0, breakIndex);
  const answerNodes = children.slice(breakIndex + 1);
  const questionText = questionNodes
    .map((node) => plainText(dom, node))
    .join('');
  if (!QUESTION_END.test(questionText.trim())) return null;
  const answerLines = lineTexts(dom, answerNodes);
  const hasMedia = answerNodes.some(
    (node) => tagOf(node) === 'img' || dom(node).find(MEDIA).length > 0
  );
  if (answerLines.length === 0 && !hasMedia) return null;
  if (answerLines.some(isOptionOrBlankLine)) return null;
  const answerMarker = answerMarkerFor(markerLength > 0);
  const front = sliceElementHtml(
    dom,
    fragmentElement(dom, questionNodes),
    markerLength,
    questionText.length
  );
  if (front.length === 0) return null;
  const answer = fragmentElement(dom, answerNodes);
  const answerText = plainText(dom, answer);
  return {
    kind: 'inline',
    front,
    back: trimBreaks(
      sliceElementHtml(dom, answer, answerMarker(answerText), answerText.length)
    ),
  };
}

function classify(dom: CheerioAPI, unit: Unit): Classified {
  if (!unit.hasContent || unit.isNote) return { kind: 'other' };
  const markerLength = questionWordMarkerLength(unit.text);
  if (markerLength === 0 && LETTER_LABEL.test(unit.text.trim())) {
    return { kind: 'other' };
  }
  if (markerLength > 0) {
    const inline = classifyInlineMarkers(dom, unit, markerLength);
    if (inline != null) return inline;
  }
  const lineBreak = classifyLineBreak(dom, unit, markerLength);
  if (lineBreak != null) return lineBreak;
  if (markerLength > 0) {
    return {
      kind: 'question',
      front: sliceElementHtml(
        dom,
        unit.element,
        markerLength,
        unit.text.length
      ),
      needsAnswerMarker: true,
    };
  }
  if (QUESTION_END.test(unit.text.trim())) {
    return {
      kind: 'question',
      front: (dom(unit.element).html() ?? '').trim(),
      needsAnswerMarker: false,
    };
  }
  return { kind: 'other' };
}

function answerMarkerFor(questionHasMarker: boolean): (text: string) => number {
  return questionHasMarker
    ? answerWordMarkerLength
    : answerWholeWordMarkerLength;
}

function renderUnit(dom: CheerioAPI, unit: Unit): Rendered {
  return { html: dom.html(unit.element) ?? '', list: unit.list };
}

function isOptionOrBlankLine(line: string): boolean {
  const text = line.trim();
  return (
    LETTER_LABEL.test(text) ||
    BLANK_ANSWER_LINE.test(text.slice(answerWordMarkerLength(text)))
  );
}

function renderAnswer(
  dom: CheerioAPI,
  answers: Unit[],
  needsAnswerMarker: boolean
): Rendered[] | null {
  if (answers.some((unit) => isOptionOrBlankLine(unit.text))) return null;
  const [first, ...rest] = answers;
  const markerLength = answerMarkerFor(needsAnswerMarker)(first.text);
  if (needsAnswerMarker && markerLength === 0) return null;
  if (markerLength === 0) {
    return answers.map((unit) => renderUnit(dom, unit));
  }
  const sliced = sliceElementHtml(
    dom,
    first.element,
    markerLength,
    first.text.length
  );
  if (sliced.length === 0) return null;
  return [
    { html: wrapLike(first.element, sliced), list: first.list },
    ...rest.map((unit) => renderUnit(dom, unit)),
  ];
}

function joinRendered(parts: Rendered[]): string {
  let html = '';
  let openList: Element | null = null;
  for (const part of parts) {
    if (part.list !== openList) {
      if (openList != null) html += `</${tagOf(openList)}>`;
      if (part.list != null) html += `<${tagOf(part.list)}>`;
      openList = part.list;
    }
    html += part.html;
  }
  if (openList != null) html += `</${tagOf(openList)}>`;
  return html;
}

interface Pairing {
  segments: Segment[];
  pairs: number;
  questions: number;
  pairedUnits: number;
}

function pairUnits(dom: CheerioAPI, units: Unit[]): Pairing {
  const classified = units.map((unit) => classify(dom, unit));
  const pairing: Pairing = {
    segments: [],
    pairs: 0,
    questions: 0,
    pairedUnits: 0,
  };
  let index = 0;
  while (index < units.length) {
    const current = classified[index];
    if (current.kind === 'inline') {
      pairing.segments.push({
        kind: 'pair',
        front: current.front,
        back: [{ html: `<p>${current.back}</p>`, list: null }],
      });
      pairing.pairs += 1;
      pairing.questions += 1;
      pairing.pairedUnits += 1;
      index += 1;
      continue;
    }
    if (current.kind === 'question') {
      pairing.questions += 1;
      let end = index + 1;
      while (
        end < units.length &&
        classified[end].kind === 'other' &&
        !units[end].isNote
      ) {
        end += 1;
      }
      const answers = units
        .slice(index + 1, end)
        .filter((unit) => unit.hasContent);
      const back =
        answers.length > 0
          ? renderAnswer(dom, answers, current.needsAnswerMarker)
          : null;
      if (back != null) {
        pairing.segments.push({ kind: 'pair', front: current.front, back });
        pairing.pairs += 1;
        pairing.pairedUnits += 1 + answers.length;
        index = end;
        continue;
      }
    }
    pairing.segments.push({ kind: 'leftover', unit: units[index] });
    index += 1;
  }
  return pairing;
}

function clearsThreshold(pairing: Pairing, unitsWithContent: number): boolean {
  return (
    pairing.pairs >= MIN_QUESTION_ANSWER_PAIRS &&
    pairing.questions / unitsWithContent >= MIN_QUESTION_SHARE &&
    pairing.pairedUnits / unitsWithContent >= MIN_PAIRED_SHARE
  );
}

function renderSegment(dom: CheerioAPI, segment: Segment): string {
  if (segment.kind === 'pair') {
    return `<details><summary>${segment.front}</summary>${joinRendered(segment.back)}</details>`;
  }
  if (!segment.unit.hasContent) {
    return '';
  }
  const front = (dom(segment.unit.element).html() ?? '').trim();
  return `<details><summary>${front}</summary></details>`;
}

export function pairWordQuestionParagraphs(html: string): string {
  const dom = cheerio.load(html, { xmlMode: false });
  const units = readUnits(dom);
  if (units == null || hasRecognisedStructure(dom, units)) {
    return html;
  }
  const unitsWithContent = units.filter(
    (unit) => unit.hasContent && !unit.isNote
  ).length;
  if (unitsWithContent === 0) {
    return html;
  }
  const pairing = pairUnits(dom, units);
  if (!clearsThreshold(pairing, unitsWithContent)) {
    return html;
  }
  return pairing.segments
    .map((segment) => renderSegment(dom, segment))
    .join('');
}
