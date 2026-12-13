// A connect started in the iOS or Mac app puts its challenge on the
// get-notion-link URL, and Notion returns the one-time state on the callback
// URL. Both URLs reach the access log and stored error events, and neither
// value belongs there (CWE-532).
const CHALLENGE = /([?&]challenge=)[^&\s"]+/g;
const NATIVE_STATE = /([?&]state=native(?::|%3A))[^&\s"]+/gi;

export function redactNotionConnectSecrets(text: string): string {
  return text
    .replace(CHALLENGE, '$1<redacted>')
    .replace(NATIVE_STATE, '$1<redacted>');
}
