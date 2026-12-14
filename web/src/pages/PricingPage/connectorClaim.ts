const STORAGE_KEY = 'connector_pass_claim';
const FRAGMENT = /^#claim_uid=([A-Za-z0-9._-]{1,80})$/;

export function forgetConnectorClaim(): void {
  globalThis.sessionStorage.removeItem(STORAGE_KEY);
}

// The claim travels in the fragment, which no server or page analytics reads.
// It is taken out of the address at once so it is not copied or recorded.
export function captureConnectorClaim(): string | null {
  const match = FRAGMENT.exec(globalThis.location.hash);
  if (match == null) {
    return globalThis.sessionStorage.getItem(STORAGE_KEY);
  }
  const claim = match[1];
  globalThis.sessionStorage.setItem(STORAGE_KEY, claim);
  globalThis.history.replaceState(
    globalThis.history.state,
    '',
    `${globalThis.location.pathname}${globalThis.location.search}`
  );
  return claim;
}
