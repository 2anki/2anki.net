import type { PlainTextQuestionPair } from './findPlainTextQuestionPairs';

const MARKDOWN_HEADING = /^#{1,6}(\s|$)/;
const BULLET_MARKER = /^[•*-]\s+/;
const QUESTION_ANSWER_LABEL = /^(?:q|a|question|answer)\s*\d*$/i;
const OPTION_LETTER = /^[a-h]$/i;
const FIXED_SEPARATORS = ['::', '：', ' – ', ' — '];
const MAX_TERM_LENGTH = 80;

interface Separator {
  index: number;
  length: number;
}

function colonBeforeWhitespace(line: string): Separator | null {
  let index = line.indexOf(':');
  while (index !== -1) {
    if (/\s/.test(line.charAt(index + 1))) {
      return { index, length: 1 };
    }
    index = line.indexOf(':', index + 1);
  }
  return null;
}

function firstSeparator(line: string): Separator | null {
  const candidates = FIXED_SEPARATORS.map((separator) => ({
    index: line.indexOf(separator),
    length: separator.length,
  })).filter((candidate) => candidate.index !== -1);
  const colon = colonBeforeWhitespace(line);
  if (colon != null) {
    candidates.push(colon);
  }
  return candidates.reduce<Separator | null>(
    (first, candidate) =>
      first == null || candidate.index < first.index ? candidate : first,
    null
  );
}

function isTerm(front: string): boolean {
  return (
    front.length > 0 &&
    front.length <= MAX_TERM_LENGTH &&
    !front.includes('{{') &&
    !QUESTION_ANSWER_LABEL.test(front) &&
    !OPTION_LETTER.test(front)
  );
}

function termLine(line: string): PlainTextQuestionPair | null {
  const text = line.replace(BULLET_MARKER, '');
  const separator = firstSeparator(text);
  if (separator == null) {
    return null;
  }
  const front = text.slice(0, separator.index).trim();
  const back = text.slice(separator.index + separator.length).trim();
  if (isTerm(front) && back.length > 0) {
    return { question: [front], answer: [back] };
  }
  return null;
}

export function findPlainTextTermLines(
  contents: string
): PlainTextQuestionPair[] {
  const lines = contents
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !MARKDOWN_HEADING.test(line));
  const pairs = lines
    .map(termLine)
    .filter((pair): pair is PlainTextQuestionPair => pair != null);
  return pairs.length * 2 > lines.length ? pairs : [];
}
