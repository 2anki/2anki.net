// Sign-in, password reset, claim, email-change and unsubscribe links carry
// their one-time token in the address, and so do OAuth callbacks. The access
// log and stored error events write every address (request line and
// referrer), so without this a log reader holds working tokens (CWE-532).
const TOKEN_IN_PATH =
  /(\/(?:api\/)?users\/r\/|\/api\/users\/verify\/|\/api\/users\/magic\/(?!confirm(?:[/?#\s"]|$))|\/api\/download\/recover\/)[^/?#\s"]+/gi;
const TOKEN_IN_QUERY =
  /((?:[?&]|%3F|%26)(?:token|t|uid|code)(?:=|%3D))(?:(?!%26)[^&#\s"])+/gi;

export function redactUrlCredentials(text: string): string {
  return text
    .replace(TOKEN_IN_PATH, '$1<redacted>')
    .replace(TOKEN_IN_QUERY, '$1<redacted>');
}
