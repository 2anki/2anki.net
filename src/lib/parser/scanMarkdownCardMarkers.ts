export interface DetailsSummaryPair {
  front: string;
  back: string;
}

const DETAILS_OPEN = '<details';
const SUMMARY_OPEN = '<summary>';
const SUMMARY_CLOSE = '</summary>';
const DETAILS_CLOSE = '</details>';
const CLOZE_OPENER = '{{c';
const UPPERCASE_A = 65;
const UPPERCASE_Z = 90;
const ASCII_CASE_OFFSET = 32;
const DIGIT_ZERO = 48;
const DIGIT_NINE = 57;
const REGEX_WHITESPACE = /\s/;

function foldAsciiCase(code: number): number {
  return code >= UPPERCASE_A && code <= UPPERCASE_Z
    ? code + ASCII_CASE_OFFSET
    : code;
}

function startsWithIgnoringAsciiCase(
  text: string,
  position: number,
  lowercaseNeedle: string
): boolean {
  if (position + lowercaseNeedle.length > text.length) {
    return false;
  }
  for (let offset = 0; offset < lowercaseNeedle.length; offset += 1) {
    if (
      foldAsciiCase(text.charCodeAt(position + offset)) !==
      lowercaseNeedle.charCodeAt(offset)
    ) {
      return false;
    }
  }
  return true;
}

function indexOfIgnoringAsciiCase(
  text: string,
  lowercaseNeedle: string,
  from: number
): number {
  let candidate = text.indexOf(lowercaseNeedle[0], from);
  while (candidate !== -1) {
    if (startsWithIgnoringAsciiCase(text, candidate, lowercaseNeedle)) {
      return candidate;
    }
    candidate = text.indexOf(lowercaseNeedle[0], candidate + 1);
  }
  return -1;
}

function rememberingNextIndex(
  find: (from: number) => number
): (from: number) => number {
  let searchedFrom = Number.POSITIVE_INFINITY;
  let found = -1;
  return (from) => {
    const stillFirst = from >= searchedFrom && (found === -1 || found >= from);
    if (!stillFirst) {
      searchedFrom = from;
      found = find(from);
    }
    return found;
  };
}

function skipRegexWhitespace(text: string, from: number): number {
  let position = from;
  while (
    position < text.length &&
    REGEX_WHITESPACE.test(String.fromCharCode(text.charCodeAt(position)))
  ) {
    position += 1;
  }
  return position;
}

interface DetailsMatch extends DetailsSummaryPair {
  end: number;
}

export function findDetailsSummaryPairs(content: string): DetailsSummaryPair[] {
  const nextDetailsOpen = rememberingNextIndex((from) =>
    indexOfIgnoringAsciiCase(content, DETAILS_OPEN, from)
  );
  const nextTagEnd = rememberingNextIndex((from) => content.indexOf('>', from));
  const nextSummaryClose = rememberingNextIndex((from) =>
    indexOfIgnoringAsciiCase(content, SUMMARY_CLOSE, from)
  );
  const nextDetailsClose = rememberingNextIndex((from) =>
    indexOfIgnoringAsciiCase(content, DETAILS_CLOSE, from)
  );

  const matchAfterTagEnd = (tagEnd: number): DetailsMatch | null => {
    const summaryOpen = skipRegexWhitespace(content, tagEnd + 1);
    if (!startsWithIgnoringAsciiCase(content, summaryOpen, SUMMARY_OPEN)) {
      return null;
    }
    const frontStart = summaryOpen + SUMMARY_OPEN.length;
    const summaryClose = nextSummaryClose(frontStart);
    if (summaryClose === -1) {
      return null;
    }
    const backStart = summaryClose + SUMMARY_CLOSE.length;
    const detailsClose = nextDetailsClose(backStart);
    if (detailsClose === -1) {
      return null;
    }
    return {
      front: content.slice(frontStart, summaryClose),
      back: content.slice(backStart, detailsClose),
      end: detailsClose + DETAILS_CLOSE.length,
    };
  };

  const pairs: DetailsSummaryPair[] = [];
  let lastTagEnd = -1;
  let lastMatch: DetailsMatch | null = null;
  let from = 0;
  let open = nextDetailsOpen(from);
  while (open !== -1) {
    const tagEnd = nextTagEnd(open + DETAILS_OPEN.length);
    if (tagEnd !== -1 && tagEnd !== lastTagEnd) {
      lastTagEnd = tagEnd;
      lastMatch = matchAfterTagEnd(tagEnd);
    }
    if (tagEnd !== -1 && lastMatch !== null) {
      pairs.push({ front: lastMatch.front, back: lastMatch.back });
      from = lastMatch.end;
    } else {
      from = open + 1;
    }
    open = nextDetailsOpen(from);
  }
  return pairs;
}

function endsWithClozeNumber(line: string, end: number): boolean {
  let digitsStart = end;
  while (digitsStart > 0) {
    const code = line.charCodeAt(digitsStart - 1);
    if (code < DIGIT_ZERO || code > DIGIT_NINE) {
      break;
    }
    digitsStart -= 1;
  }
  return (
    digitsStart < end &&
    digitsStart >= CLOZE_OPENER.length &&
    line.slice(digitsStart - CLOZE_OPENER.length, digitsStart) === CLOZE_OPENER
  );
}

export function indexOfSeparatorColon(line: string): number {
  let idx = line.indexOf('::');
  while (idx !== -1) {
    if (!endsWithClozeNumber(line, idx)) {
      return idx;
    }
    idx = line.indexOf('::', idx + 2);
  }
  return -1;
}
