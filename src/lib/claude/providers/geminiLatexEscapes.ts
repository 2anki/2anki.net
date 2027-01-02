const JSON_ESCAPES_KEPT_EVERYWHERE = new Set(['"', '\\', '/']);
const JSON_ESCAPES_KEPT_OUTSIDE_MATH = new Set(['b', 'f', 'n', 'r', 't']);
const MATH_OPENERS = new Set(['(', '[']);
const MATH_CLOSERS = new Set([')', ']']);
const UNICODE_ESCAPE = /^u[0-9a-fA-F]{4}/;

function keepsEscape(text: string, next: string, at: number, inMath: boolean) {
  if (JSON_ESCAPES_KEPT_EVERYWHERE.has(next)) return true;
  if (inMath) return false;
  if (JSON_ESCAPES_KEPT_OUTSIDE_MATH.has(next)) return true;
  return UNICODE_ESCAPE.test(text.slice(at, at + 5));
}

export function escapeRawLatexBackslashes(text: string): string {
  let out = '';
  let inString = false;
  let inMath = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!inString) {
      if (c === '"') inString = true;
      out += c;
      continue;
    }
    if (c === '"') {
      inString = false;
      inMath = false;
      out += c;
      continue;
    }
    if (c !== '\\' || i + 1 >= text.length) {
      out += c;
      continue;
    }
    const next = text[i + 1];
    if (inMath && next === '\\') {
      out += String.raw`\\\\`;
      i++;
      continue;
    }
    if (keepsEscape(text, next, i + 1, inMath)) {
      out += c + next;
      i++;
      continue;
    }
    if (MATH_OPENERS.has(next)) inMath = true;
    else if (MATH_CLOSERS.has(next)) inMath = false;
    out += String.raw`\\`;
  }
  return out;
}
