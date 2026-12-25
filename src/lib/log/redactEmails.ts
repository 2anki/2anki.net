const EMAIL =
  /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@(?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,63}(?![A-Za-z0-9-])/gu;

const UNREDACTABLE = '<text too long to redact>';

export function redactEmails(text: string): string {
  try {
    return text.replace(EMAIL, '<email>');
  } catch (error) {
    if (error instanceof RangeError) {
      return UNREDACTABLE;
    }
    throw error;
  }
}
