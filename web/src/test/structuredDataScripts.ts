export const SCRIPT_BREAKOUT =
  '</script><script>window.__breakout = true</script><!-- <p>injected</p>';

export const LINE_SEPARATOR = String.fromCodePoint(0x2028);
export const PARAGRAPH_SEPARATOR = String.fromCodePoint(0x2029);

const SCRIPT_UNSAFE_CHARACTERS = [
  '<',
  '>',
  '&',
  LINE_SEPARATOR,
  PARAGRAPH_SEPARATOR,
];

export function scriptUnsafeCharactersIn(text: string): string[] {
  return SCRIPT_UNSAFE_CHARACTERS.filter((character) =>
    text.includes(character)
  );
}

export interface ParsedHtmlScripts {
  structuredData: unknown[];
  otherScriptCount: number;
  elementCount: number;
}

export function parseStructuredDataScripts(html: string): ParsedHtmlScripts {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const structuredDataScripts = Array.from(
    parsed.querySelectorAll('script[type="application/ld+json"]')
  );
  return {
    structuredData: structuredDataScripts.map((script) =>
      JSON.parse(script.textContent ?? '')
    ),
    otherScriptCount:
      parsed.querySelectorAll('script').length - structuredDataScripts.length,
    elementCount: parsed.querySelectorAll('*').length,
  };
}

export function reparseRenderedDocument(): ParsedHtmlScripts {
  return parseStructuredDataScripts(
    `<!doctype html>${document.documentElement.outerHTML}`
  );
}

export function liveScriptCount(): number {
  return document.querySelectorAll('script').length;
}

export function liveElementCount(): number {
  return document.querySelectorAll('*').length;
}
