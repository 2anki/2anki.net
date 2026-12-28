import type { CheerioAPI } from 'cheerio';
import type { AnyNode, Element } from 'domhandler';

import type { WordLayoutRule } from '../../../types/RescueCandidate';
import { loadCardDocument } from '../../../lib/parser/loadCardHtml';
import { firstDescendantTag } from '../../../lib/parser/helpers/firstDescendantTag';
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
const MEDIA_TAGS: ReadonlySet<string> = new Set(MEDIA.split(','));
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

function hasMedia(element: Element): boolean {
  return firstDescendantTag(element, MEDIA_TAGS) != null;
}

function nodeHoldsMedia(node: AnyNode): boolean {
  return (
    tagOf(node) === 'img' || (node.type === 'tag' && hasMedia(node as Element))
  );
}

function toUnit(dom: CheerioAPI, element: Element, list: Element | null): Unit {
  const text = plainText(dom, element);
  return {
    element,
    list,
    text,
    hasContent: text.trim().length > 0 || hasMedia(element),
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
  const clones = dom(nodes).clone();
  for (const clone of clones.toArray()) {
    clone.parent = null;
  }
  holder.append(clones);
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
  if (hasMedia(unit.element)) return null;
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
  const answerHasMedia = answerNodes.some(nodeHoldsMedia);
  if (answerLines.length === 0 && !answerHasMedia) return null;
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
  const dom = loadCardDocument(html);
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

const LAYOUT_LABEL = /^\s*((?:\p{L}|\p{M}){2,}|\p{Lo})(?:\s*\d+)?\s*[:：]\s*/u;

function escapeRegExp(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

function unitLines(dom: CheerioAPI, unit: Unit): string[] {
  return lineTexts(dom, dom(unit.element).contents().toArray());
}

function hasOptionOrBlankLines(dom: CheerioAPI, units: Unit[]): boolean {
  return units.some(
    (unit) =>
      unit.hasContent &&
      (isOptionOrBlankLine(unit.text) ||
        unitLines(dom, unit).some(isOptionOrBlankLine))
  );
}

function innerHtml(dom: CheerioAPI, unit: Unit): string {
  return (dom(unit.element).html() ?? '').trim();
}

function pairSegment(front: string, back: Rendered[]): Segment {
  return { kind: 'pair', front, back };
}

function isNumberedItem(unit: Unit): boolean {
  return unit.list != null && tagOf(unit.list) === 'ol';
}

const PAIR_FRONT_END = /[?？\u037e\u061f:：]$/;

interface Alignment {
  segments: Segment[];
  frontsThatAsk: number;
}

function alignTwos(
  dom: CheerioAPI,
  cardUnits: Unit[],
  skipFirst: boolean
): Alignment {
  const alignment: Alignment = { segments: [], frontsThatAsk: 0 };
  for (let index = 0; index < cardUnits.length; index += 1) {
    const question = cardUnits[index];
    const answer = cardUnits[index + 1];
    const skipped = skipFirst && index === 0;
    if (skipped || question.isNote || answer == null || answer.isNote) {
      alignment.segments.push({ kind: 'leftover', unit: question });
      continue;
    }
    if (PAIR_FRONT_END.test(question.text.trim())) {
      alignment.frontsThatAsk += 1;
    }
    alignment.segments.push(
      pairSegment(innerHtml(dom, question), [renderUnit(dom, answer)])
    );
    index += 1;
  }
  return alignment;
}

function pairsInTwos(dom: CheerioAPI, cardUnits: Unit[]): Segment[] {
  const fromFirst = alignTwos(dom, cardUnits, false);
  const toPair = cardUnits.filter((unit) => !unit.isNote).length;
  if (toPair % 2 === 0) return fromFirst.segments;
  const fromSecond = alignTwos(dom, cardUnits, true);
  return fromSecond.frontsThatAsk > fromFirst.frontsThatAsk
    ? fromSecond.segments
    : fromFirst.segments;
}

function nextLineSegments(dom: CheerioAPI, units: Unit[]): Segment[] {
  const cardUnits = units.filter((unit) => unit.hasContent);
  const numbered = cardUnits.some(
    (unit) => isNumberedItem(unit) && !unit.isNote
  );
  if (!numbered) {
    return pairsInTwos(dom, cardUnits);
  }
  const segments: Segment[] = [];
  let index = 0;
  while (index < cardUnits.length) {
    const question = cardUnits[index];
    if (!isNumberedItem(question) || question.isNote) {
      segments.push({ kind: 'leftover', unit: question });
      index += 1;
      continue;
    }
    let end = index + 1;
    while (
      end < cardUnits.length &&
      !isNumberedItem(cardUnits[end]) &&
      !cardUnits[end].isNote
    ) {
      end += 1;
    }
    const answers = cardUnits.slice(index + 1, end);
    if (answers.length === 0) {
      segments.push({ kind: 'leftover', unit: question });
    } else {
      segments.push(
        pairSegment(
          innerHtml(dom, question),
          answers.map((unit) => renderUnit(dom, unit))
        )
      );
    }
    index = end;
  }
  return segments;
}

interface LearnedLabels {
  question: string;
  answer: string;
}

function labelOf(text: string): { word: string; length: number } | null {
  const match = LAYOUT_LABEL.exec(text);
  if (match == null) return null;
  return { word: match[1].toLocaleLowerCase(), length: match[0].length };
}

const INLINE_LAYOUT_LABEL =
  /(?:^|\s)((?:\p{L}|\p{M}){2,}|\p{Lo})(?:\s*\d+)?\s*[:：]/gu;

function inlineLabelsAfter(text: string, from: number, other: string) {
  return [...text.slice(from).matchAll(INLINE_LAYOUT_LABEL)]
    .map((match) => match[1].toLocaleLowerCase())
    .filter((word) => word !== other);
}

interface LabelledUnit {
  unit: Unit;
  label: { word: string; length: number };
}

function labelledUnits(units: Unit[]): LabelledUnit[] {
  return units.flatMap((unit) => {
    if (!unit.hasContent || unit.isNote) return [];
    const label = labelOf(unit.text);
    return label == null ? [] : [{ unit, label }];
  });
}

function answerCandidates(
  { unit, label }: LabelledUnit,
  question: string
): string[] {
  if (label.word !== question) return [label.word];
  return [...new Set(inlineLabelsAfter(unit.text, label.length, question))];
}

function countUses(words: string[]): Map<string, number> {
  const uses = new Map<string, number>();
  for (const word of words) uses.set(word, (uses.get(word) ?? 0) + 1);
  return uses;
}

function learnLabels(units: Unit[]): LearnedLabels | null {
  const labelled = labelledUnits(units);
  const recurs = (uses: Map<string, number>, word: string) =>
    (uses.get(word) ?? 0) >= MIN_QUESTION_ANSWER_PAIRS;
  const starts = countUses(labelled.map(({ label }) => label.word));
  const first = labelled.findIndex(({ label }) => recurs(starts, label.word));
  if (first === -1) return null;
  const question = labelled[first].label.word;
  const candidates = labelled
    .slice(first)
    .flatMap((entry) => answerCandidates(entry, question));
  const answerUses = countUses(candidates);
  const answer = candidates.find((word) => recurs(answerUses, word));
  return answer == null ? null : { question, answer };
}

interface MarkerSpan {
  start: number;
  end: number;
}

function inlineAnswerLabel(
  text: string,
  from: number,
  answer: string
): MarkerSpan | null {
  const pattern = new RegExp(
    String.raw`(^|[\s(])(${escapeRegExp(answer)})(?:\s*\d+)?\s*[:：]\s*`,
    'iu'
  );
  const match = pattern.exec(text.slice(from));
  if (match == null) return null;
  const start = from + match.index + match[1].length;
  return { start, end: from + match.index + match[0].length };
}

function labelledAnswer(dom: CheerioAPI, unit: Unit, answer: string): Rendered {
  const label = labelOf(unit.text);
  if (label == null || label.word !== answer) return renderUnit(dom, unit);
  const sliced = sliceElementHtml(
    dom,
    unit.element,
    label.length,
    unit.text.length
  );
  return { html: wrapLike(unit.element, sliced), list: unit.list };
}

function labelSegments(dom: CheerioAPI, units: Unit[]): Segment[] {
  const labels = learnLabels(units);
  const cardUnits = units.filter((unit) => unit.hasContent);
  if (labels == null) {
    return cardUnits.map((unit) => ({ kind: 'leftover', unit }));
  }
  const startsQuestion = (unit: Unit) =>
    !unit.isNote && labelOf(unit.text)?.word === labels.question;
  const segments: Segment[] = [];
  let index = 0;
  while (index < cardUnits.length) {
    const unit = cardUnits[index];
    if (!startsQuestion(unit)) {
      segments.push({ kind: 'leftover', unit });
      index += 1;
      continue;
    }
    const markerLength = labelOf(unit.text)?.length ?? 0;
    const inline = inlineAnswerLabel(unit.text, markerLength, labels.answer);
    if (
      inline != null &&
      unit.text.slice(inline.end).trim().length > 0 &&
      unit.text.slice(markerLength, inline.start).trim().length > 0
    ) {
      segments.push(
        pairSegment(
          trimBreaks(
            sliceElementHtml(dom, unit.element, markerLength, inline.start)
          ),
          [
            {
              html: `<p>${trimBreaks(sliceElementHtml(dom, unit.element, inline.end, unit.text.length))}</p>`,
              list: null,
            },
          ]
        )
      );
      index += 1;
      continue;
    }
    let end = index + 1;
    while (
      end < cardUnits.length &&
      !startsQuestion(cardUnits[end]) &&
      !cardUnits[end].isNote
    ) {
      end += 1;
    }
    const answers = cardUnits.slice(index + 1, end);
    const front = sliceElementHtml(
      dom,
      unit.element,
      markerLength,
      unit.text.length
    );
    if (answers.length === 0 || front.trim().length === 0) {
      segments.push({ kind: 'leftover', unit });
    } else {
      segments.push(
        pairSegment(
          front,
          answers.map((answer) => labelledAnswer(dom, answer, labels.answer))
        )
      );
    }
    index = end;
  }
  return segments;
}

function lineBreakSegment(dom: CheerioAPI, unit: Unit): Segment {
  const children = dom(unit.element).contents().toArray();
  const breakIndex = children.findIndex((node) => tagOf(node) === 'br');
  if (unit.isNote || breakIndex <= 0) return { kind: 'leftover', unit };
  const questionNodes = children.slice(0, breakIndex);
  const answerNodes = children.slice(breakIndex + 1);
  const front = trimBreaks(
    dom(fragmentElement(dom, questionNodes)).html() ?? ''
  );
  const back = trimBreaks(dom(fragmentElement(dom, answerNodes)).html() ?? '');
  const answerHasContent =
    lineTexts(dom, answerNodes).length > 0 || answerNodes.some(nodeHoldsMedia);
  if (front.length === 0 || !answerHasContent) {
    return { kind: 'leftover', unit };
  }
  return pairSegment(front, [{ html: `<p>${back}</p>`, list: null }]);
}

function lineBreakSegments(dom: CheerioAPI, units: Unit[]): Segment[] {
  return units
    .filter((unit) => unit.hasContent)
    .map((unit) => lineBreakSegment(dom, unit));
}

const TERM_SEPARATORS: readonly RegExp[] = [/\t/g, / [-–—] /g, /: |： ?/g];

interface TermSplit {
  start: number;
  end: number;
  backText: string;
}

function mediaOffsets(dom: CheerioAPI, element: Element): Map<Element, number> {
  const offsets = new Map<Element, number>();
  let offset = 0;
  const walk = (node: AnyNode) => {
    if (node.type === 'text') {
      offset += plainText(dom, node).length;
      return;
    }
    if (node.type !== 'tag') return;
    const child = node as Element;
    if (MEDIA_TAGS.has(tagOf(child))) offsets.set(child, offset);
    for (const grandchild of child.children) walk(grandchild);
  };
  for (const child of element.children) walk(child);
  return offsets;
}

function sliceSide(
  dom: CheerioAPI,
  element: Element,
  span: { from: number; to: number },
  keepMedia: (offset: number) => boolean
): string {
  const copy = dom(element).clone().get(0) as Element;
  for (const [media, offset] of mediaOffsets(dom, copy)) {
    if (!keepMedia(offset)) dom(media).remove();
  }
  return trimBreaks(sliceElementHtml(dom, copy, span.from, span.to));
}

function splitTerm(
  dom: CheerioAPI,
  unit: Unit,
  separator: RegExp
): TermSplit | null {
  const media = [...mediaOffsets(dom, unit.element).values()];
  const firstMedia = media.reduce((least, at) => Math.min(least, at), Infinity);
  const lastMedia = media.reduce((most, at) => Math.max(most, at), -1);
  const firstText = unit.text.search(/\S/);
  const lastText = unit.text.trimEnd().length - 1;
  for (const match of unit.text.matchAll(separator)) {
    const start = match.index;
    const end = start + match[0].length;
    const frontHasContent =
      (firstText !== -1 && firstText < start) || firstMedia <= start;
    if (!frontHasContent) continue;
    if (lastText < end && lastMedia < end) return null;
    return { start, end, backText: unit.text.slice(end).trim() };
  }
  return null;
}

function termSegment(dom: CheerioAPI, unit: Unit, split: TermSplit): Segment {
  const front = sliceSide(
    dom,
    unit.element,
    { from: 0, to: split.start },
    (offset) => offset <= split.start
  );
  const back = sliceSide(
    dom,
    unit.element,
    { from: split.end, to: unit.text.length },
    (offset) => offset >= split.end
  );
  return pairSegment(front, [{ html: `<p>${back}</p>`, list: null }]);
}

function documentSeparator(dom: CheerioAPI, cardUnits: Unit[]): RegExp | null {
  let chosen: RegExp | null = null;
  let most = 0;
  for (const separator of TERM_SEPARATORS) {
    const split = cardUnits.filter(
      (unit) => splitTerm(dom, unit, separator) != null
    ).length;
    if (split > most) {
      chosen = separator;
      most = split;
    }
  }
  return chosen;
}

function termDefinitionSegments(dom: CheerioAPI, units: Unit[]): Segment[] {
  const cardUnits = units.filter((unit) => unit.hasContent);
  const separator = documentSeparator(
    dom,
    cardUnits.filter((unit) => !unit.isNote)
  );
  if (separator == null) return [];
  const segments: Segment[] = [];
  for (const unit of cardUnits) {
    const split = unit.isNote ? null : splitTerm(dom, unit, separator);
    if (split == null) {
      segments.push({ kind: 'leftover', unit });
      continue;
    }
    if (BLANK_ANSWER_LINE.test(split.backText)) return [];
    segments.push(termSegment(dom, unit, split));
  }
  return segments;
}

const LAYOUT_SEGMENTS = new Map<
  WordLayoutRule,
  (dom: CheerioAPI, units: Unit[]) => Segment[]
>([
  ['next-line', nextLineSegments],
  ['labels', labelSegments],
  ['line-break', lineBreakSegments],
  ['term-definition', termDefinitionSegments],
]);

export function forceWordLayout(html: string, layout: WordLayoutRule): string {
  const dom = loadCardDocument(html);
  const units = readUnits(dom);
  if (
    units == null ||
    hasRecognisedStructure(dom, units) ||
    hasOptionOrBlankLines(dom, units)
  ) {
    return html;
  }
  const segmentsFor = LAYOUT_SEGMENTS.get(layout);
  const segments = segmentsFor == null ? [] : segmentsFor(dom, units);
  if (!segments.some((segment) => segment.kind === 'pair')) {
    return html;
  }
  return segments.map((segment) => renderSegment(dom, segment)).join('');
}
