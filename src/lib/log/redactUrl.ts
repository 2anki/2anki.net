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
const QUERY_TAIL = String.raw`(?:[?#][^\s'"<>]*)?`;
const FULL_ADDRESS = String.raw`\bhttps?:\/\/[^\s)'"<>?#]+`;
const PROTOCOL_RELATIVE_ADDRESS = String.raw`(?<![\w:/.~-])\/\/[a-z\d-]+(?:\.[a-z\d-]+)*(?::\d+)?(?:\/[^\s)'"<>?#]*)?`;
const ROOTED_PATH = String.raw`(?<![\w:/.~-])\/(?!\/)[^\s)'"<>?#]*`;
const ADDRESS_IN_TEXT = new RegExp(
  `(?:${FULL_ADDRESS}|${PROTOCOL_RELATIVE_ADDRESS}|${ROOTED_PATH})${QUERY_TAIL}`,
  'gi'
);
const FULL_SCHEME = /^https?:/i;
const QUERY_START = /[?#]/;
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

function lastSegment(address: string): string {
  return address.slice(address.lastIndexOf('/') + 1);
}

function hasPath(address: string): boolean {
  if (FULL_SCHEME.test(address) || address.startsWith('//')) {
    return address.slice(address.indexOf('//') + 2).includes('/');
  }
  return true;
}

function splitStackPosition(address: string): [string, string] {
  const queryAt = address.search(QUERY_START);
  if (queryAt === -1) {
    if (!hasPath(address)) return [address, ''];
    const position = STACK_POSITION.exec(address)?.[0] ?? '';
    return [address.slice(0, address.length - position.length), position];
  }
  const base = address.slice(0, queryAt);
  if (!SCRIPT_FILE.test(lastSegment(base))) return [base, ''];
  const position = STACK_POSITION.exec(address.slice(queryAt))?.[0] ?? '';
  return [base, position];
}

function redactAddress(address: string): string {
  if (FULL_SCHEME.test(address)) return redactPageUrl(address) ?? '<url>';
  if (address.startsWith('//')) {
    const redacted = redactPageUrl(`https:${address}`);
    return redacted == null ? '<url>' : redacted.slice('https:'.length);
  }
  return redactPath(address);
}

function trailingClosersStart(match: string): number {
  let start = match.length;
  while (start > 0 && match[start - 1] === ')') start -= 1;
  return start;
}

export function redactUrlsInText(text: string): string {
  return text.replace(ADDRESS_IN_TEXT, (match) => {
    const closersStart = trailingClosersStart(match);
    const closers = match.slice(closersStart);
    const withoutClosers = match.slice(0, closersStart);
    const [address, position] = splitStackPosition(withoutClosers);
    return `${redactAddress(address)}${position}${closers}`;
  });
}
