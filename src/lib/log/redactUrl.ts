// Page addresses carry one-time tokens (/users/r/:token, /s/:id, ?token=,
// Checkout session ids) and a mistyped address can carry anything. An error
// report keeps the origin and the path segments that read as route words, the
// same rule as web/src/lib/layoutShiftReport.ts shiftPath, plus script file
// names so a stack stays readable. Query and fragment are dropped (CWE-532).
const PATH_MAX_SEGMENTS = 4;
const ROUTE_WORD_PART = /^\d?[a-z]+\d?$/;
const SINGLE_WORD_MAX_LENGTH = 24;
const HYPHENATED_MAX_LENGTH = 40;
const SCRIPT_FILE = /^[\w.-]{1,80}\.(?:m?js|css|map)$/;
const URL_IN_TEXT = /https?:\/\/[^\s)'"<>]+/g;
const STACK_POSITION = /(?::\d+){1,2}$/;
const ID_SEGMENT = ':id';

function isRouteWord(segment: string): boolean {
  const maxLength = segment.includes('-')
    ? HYPHENATED_MAX_LENGTH
    : SINGLE_WORD_MAX_LENGTH;
  return (
    segment.length <= maxLength &&
    segment.split('-').every((part) => ROUTE_WORD_PART.test(part))
  );
}

function redactPath(pathname: string): string {
  const segments = pathname.split('/').filter((segment) => segment !== '');
  const safe = segments
    .slice(0, PATH_MAX_SEGMENTS)
    .map((segment) =>
      isRouteWord(segment) || SCRIPT_FILE.test(segment) ? segment : ID_SEGMENT
    );
  return `/${safe.join('/')}`;
}

export function redactPageUrl(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }
  return `${parsed.origin}${redactPath(parsed.pathname)}`;
}

function splitStackPosition(address: string): [string, string] {
  const afterScheme = address.slice(address.indexOf('//') + 2);
  if (!afterScheme.includes('/')) return [address, ''];
  const position = STACK_POSITION.exec(address)?.[0] ?? '';
  return [address.slice(0, address.length - position.length), position];
}

export function redactUrlsInText(text: string): string {
  return text.replace(URL_IN_TEXT, (match) => {
    const [address, position] = splitStackPosition(match);
    return `${redactPageUrl(address) ?? '<url>'}${position}`;
  });
}
