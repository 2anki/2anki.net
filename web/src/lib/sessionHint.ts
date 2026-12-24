/**
 * The server marks `<html data-auth="1">` when the page request carried a
 * session cookie. Until user locals load, it says which page the visitor is
 * about to see, so that page can be laid out from first paint instead of
 * shifting once locals arrive, and lets a signed-out page skip calls that need
 * a session. The session cookie is HttpOnly, so this is the only way page code
 * can tell one exists. Never decide access with it: the server does that.
 */
export function hasSessionHint(): boolean {
  return globalThis.document?.documentElement?.dataset.auth === '1';
}
