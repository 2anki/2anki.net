const MAX_DECK_NAME_CHARACTERS = 120;
const MAX_INPUT_CODE_UNITS = MAX_DECK_NAME_CHARACTERS * 32;

const INVISIBLE_CHARACTERS =
  /[\u00AD\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
const CONTROL_CHARACTERS = /[\p{Cc}\u2028\u2029]+/gu;
const DEFAULT_IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;
const URL_WITH_SCHEME =
  /:\/\/|\b(?:mailto|tel|sms|facetime|xmpp|magnet|skype|callto):./i;
const DOTS_WITH_TEXT = /[\u2488-\u249B\u33C2\u33C7\u33D8\u{1F100}]/gu;
const DOT_RUN = /[.\u2024-\u2026\u3002\uFE12\uFE19\uFE30\uFE52\uFF0E\uFF61]+/gu;
const SINGLE_DOT = /^[.\u2024\u3002\uFE12\uFE52\uFF0E\uFF61]$/u;
const IDEOGRAPHIC_DOT = /\u3002/g;
const DOTTED_QUAD = /\d+(?:\.\d+){3}/;
const WORD = /\P{White_Space}+/gu;
const ASCII_DIGIT = /^[0-9]$/;
const MEANINGFUL_CHARACTER = /[\p{L}\p{N}\p{S}]/u;

export function linkSkeleton(text: string): string {
  return text
    .normalize('NFKC')
    .replace(DEFAULT_IGNORABLE, () => '')
    .replace(IDEOGRAPHIC_DOT, () => '.');
}

function isAsciiDigit(character: string | undefined): boolean {
  return character != null && ASCII_DIGIT.test(character);
}

function unlinkWord(word: string): string {
  const keepsNumberDots = !DOTTED_QUAD.test(linkSkeleton(word));
  return word.replace(DOT_RUN, (run: string, offset: number) => {
    const next = word[offset + run.length];
    if (next === undefined) return run;
    const isDecimal =
      SINGLE_DOT.test(run) &&
      isAsciiDigit(word[offset - 1]) &&
      isAsciiDigit(next);
    return keepsNumberDots && isDecimal ? run : `${run} `;
  });
}

export function attachmentDeckName(title: unknown): string | null {
  if (typeof title !== 'string') return null;
  const printable = title
    .slice(0, MAX_INPUT_CODE_UNITS)
    .replace(INVISIBLE_CHARACTERS, () => '')
    .replace(CONTROL_CHARACTERS, () => ' ')
    .trim();
  const capped = Array.from(printable)
    .slice(0, MAX_DECK_NAME_CHARACTERS)
    .join('')
    .trim();
  return capped === '' ? null : capped;
}

export function cleanDeckName(title: unknown): string | null {
  const name = attachmentDeckName(title);
  if (name == null || URL_WITH_SCHEME.test(linkSkeleton(name))) return null;
  const unlinked = name
    .replace(DOTS_WITH_TEXT, (character) => character.normalize('NFKC'))
    .replace(WORD, unlinkWord);
  return MEANINGFUL_CHARACTER.test(unlinked) ? unlinked : null;
}
