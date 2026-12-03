// Notion errors that BlockHandler confirmed against the page itself: the page
// stopped being shared, or the connection was revoked, mid-conversion. The
// back-side render fallbacks rethrow these instead of turning them into a
// placeholder, so the conversion fails rather than ship without its backs.
const confirmedPageAccessLost = new WeakSet<object>();

export function markPageAccessLost(error: object): void {
  confirmedPageAccessLost.add(error);
}

export function isPageAccessLost(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    confirmedPageAccessLost.has(error)
  );
}
