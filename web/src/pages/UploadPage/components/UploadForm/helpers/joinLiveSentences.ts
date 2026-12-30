const SENTENCE_END = /[.!?。！？؟]$/;

const FULL_WIDTH_STOP_LANGUAGES: readonly string[] = ['ja', 'zh'];

export function usesFullWidthStops(language: string): boolean {
  return FULL_WIDTH_STOP_LANGUAGES.some(
    (code) => language === code || language.startsWith(`${code}-`)
  );
}

// Japanese and Chinese close a sentence with 。 and start the next with no space.
export function joinLiveSentences(
  status: string,
  line: string,
  language: string
): string {
  if (status === '') return line;
  if (usesFullWidthStops(language)) {
    return SENTENCE_END.test(status)
      ? `${status}${line}`
      : `${status}。${line}`;
  }
  return SENTENCE_END.test(status) ? `${status} ${line}` : `${status}. ${line}`;
}
