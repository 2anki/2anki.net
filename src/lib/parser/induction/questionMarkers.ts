// Question/answer boundary markers across the 10 supported document languages.
// A document's language is independent of the account's UI language — a German
// deck can be uploaded under an English UI — so the marker set is a fixed union
// matched regardless of locale. Keying marker choice off i18n settings would
// break determinism: the same input must always yield the same .apkg.
//
// These markers locate a card boundary on PLAIN text only. The card's front and
// back are always rendered from the rich source (rich text / inner HTML), so
// bold, highlight and equations survive. Case-insensitive matching covers Latin
// and Cyrillic case; Japanese has no case. A trailing colon (:, or fullwidth ：)
// is required so an ordinary word that merely starts with a marker letter —
// Osmosis, Photosynthesis — is never mistaken for a marker. A period is NOT a
// valid separator: 'Q. What…' / 'A. London' / 'V. Conclusion' / 'P. 42' are MCQ
// option labels, Roman-numeral outlines and page refs, not question/answer
// boundaries — matching them shipped an MCQ's first option as the answer.
//
//   en Q/A · de F/A · es P/R · pt P/R · fr Q/R · it D/R
//   nl V/A · pl P/O · ru В/О · ja 問/答
export const QUESTION_MARKERS = ['Q', 'F', 'P', 'D', 'V', 'В', '問'] as const;

export const ANSWER_MARKERS = ['A', 'R', 'O', 'О', '答'] as const;

// A neutral, language-independent term/definition separator (term::definition).
export const TERM_DEFINITION_SEPARATOR = '::';

// Index of the first `::` that is NOT inside a `{{…}}` span, or -1. Anki cloze
// syntax reuses `::` inside `{{c1::answer::hint}}`, so a naive indexOf('::')
// would split a cloze card in half — treat text inside cloze braces as opaque.
export function findTermDefinitionSeparator(text: string): number {
  let clozeDepth = 0;
  for (let i = 0; i + 1 < text.length; i += 1) {
    const pair = text[i] + text[i + 1];
    if (pair === '{{') {
      clozeDepth += 1;
      i += 1;
      continue;
    }
    if (pair === '}}') {
      if (clozeDepth > 0) {
        clozeDepth -= 1;
      }
      i += 1;
      continue;
    }
    if (clozeDepth === 0 && pair === TERM_DEFINITION_SEPARATOR) {
      return i;
    }
  }
  return -1;
}

const MARKER_SEPARATOR = '[:：]';

function markerPattern(markers: readonly string[]): RegExp {
  return new RegExp(
    `^\\s*(?:${markers.join('|')})\\s*${MARKER_SEPARATOR}\\s*`,
    'i'
  );
}

export const QUESTION_MARKER_PATTERN = markerPattern(QUESTION_MARKERS);
export const ANSWER_MARKER_PATTERN = markerPattern(ANSWER_MARKERS);

// Read only by the Word converter (pairWordQuestionParagraphs). Same ten
// languages and separator as the single letters; a letter needs a number here.
//
//   en Question/Answer · de Frage/Antwort · es Pregunta/Respuesta
//   pt Pergunta/Resposta · fr Question/Réponse · it Domanda/Risposta
//   nl Vraag/Antwoord · pl Pytanie/Odpowiedź · ru Вопрос/Ответ · ja 問題/解答
export const QUESTION_WORD_MARKERS = [
  'Question',
  'Frage',
  'Pregunta',
  'Pergunta',
  'Domanda',
  'Vraag',
  'Pytanie',
  'Вопрос',
  '問題',
] as const;

export const ANSWER_WORD_MARKERS = [
  'Answer',
  'Antwort',
  'Respuesta',
  'Resposta',
  'Réponse',
  'Risposta',
  'Antwoord',
  'Odpowiedź',
  'Ответ',
  '解答',
] as const;

const MARKER_NUMBER = '[0-9０-９]+';

function wordOrNumberedMarker(
  words: readonly string[],
  letters: readonly string[]
): string {
  return (
    `(?:(?:${words.join('|')})\\s*(?:${MARKER_NUMBER}\\s*)?` +
    `|(?:${letters.join('|')})\\s*${MARKER_NUMBER}\\s*)${MARKER_SEPARATOR}\\s*`
  );
}

const QUESTION_WORD_MARKER = wordOrNumberedMarker(
  QUESTION_WORD_MARKERS,
  QUESTION_MARKERS
);
const ANSWER_WORD_MARKER = wordOrNumberedMarker(
  ANSWER_WORD_MARKERS,
  ANSWER_MARKERS
);

const QUESTION_WORD_MARKER_PATTERN = new RegExp(
  `^\\s*${QUESTION_WORD_MARKER}`,
  'iu'
);
const ANSWER_WORD_MARKER_PATTERN = new RegExp(
  `^\\s*${ANSWER_WORD_MARKER}`,
  'iu'
);
const ANSWER_WHOLE_WORD_MARKER_PATTERN = new RegExp(
  `^\\s*(?:${ANSWER_WORD_MARKERS.join('|')})\\s*(?:${MARKER_NUMBER}\\s*)?${MARKER_SEPARATOR}\\s*`,
  'iu'
);
const INLINE_ANSWER_WORD_MARKER_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}])${ANSWER_WORD_MARKER}`,
  'iu'
);

export function questionWordMarkerLength(text: string): number {
  return QUESTION_WORD_MARKER_PATTERN.exec(text)?.[0].length ?? 0;
}

export function answerWordMarkerLength(text: string): number {
  return ANSWER_WORD_MARKER_PATTERN.exec(text)?.[0].length ?? 0;
}

export function answerWholeWordMarkerLength(text: string): number {
  return ANSWER_WHOLE_WORD_MARKER_PATTERN.exec(text)?.[0].length ?? 0;
}

export interface MarkerSpan {
  start: number;
  end: number;
}

export function findInlineAnswerWordMarker(
  text: string,
  from: number
): MarkerSpan | null {
  const match = INLINE_ANSWER_WORD_MARKER_PATTERN.exec(text.slice(from));
  if (match == null) {
    return null;
  }
  const start = from + match.index;
  return { start, end: start + match[0].length };
}

export function startsWithQuestionMarker(text: string): boolean {
  return QUESTION_MARKER_PATTERN.test(text);
}

export function startsWithAnswerMarker(text: string): boolean {
  return ANSWER_MARKER_PATTERN.test(text);
}

// Length of the leading marker (and its separator/whitespace) matched at the
// start of the plain text, or 0 if none. Callers slice this many characters off
// the rich source so the marker itself never appears on the card.
export function questionMarkerLength(text: string): number {
  return QUESTION_MARKER_PATTERN.exec(text)?.[0].length ?? 0;
}

export function answerMarkerLength(text: string): number {
  return ANSWER_MARKER_PATTERN.exec(text)?.[0].length ?? 0;
}
