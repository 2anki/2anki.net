// How long one account's marker holds before a new conversion may take it
// over. Conversions have no overall time limit, so this is a ceiling on how
// long a conversion that never reports back can keep the account marked.
export const CREDIT_MARKER_MAX_AGE_MS = 60 * 60 * 1000;

// One conversion per account may draw on credits that are not a plan's (the
// free gift, bought credits) at a time in this process. A conversion's
// in-flight holds live in its own worker or in the web process, so two
// conversions would each get a fresh set of holds; one at a time keeps the
// overshoot to one conversion's. Taking the marker is synchronous, so two
// requests can never both pass the check between awaits.
export interface CreditMarker {
  userId: number;
  token: symbol;
}

const markers = new Map<number, { token: symbol; takenAt: number }>();

export function creditMarkerHeld(
  userId: number,
  now: number = Date.now()
): boolean {
  const held = markers.get(userId);
  return held != null && now - held.takenAt < CREDIT_MARKER_MAX_AGE_MS;
}

export function takeCreditMarker(
  userId: number,
  now: number = Date.now()
): CreditMarker | null {
  if (creditMarkerHeld(userId, now)) {
    return null;
  }
  const token = Symbol('credit-marker');
  markers.set(userId, { token, takenAt: now });
  return { userId, token };
}

// Releases only the marker this conversion took, so a conversion that outlived
// the maximum age cannot clear the marker a newer conversion now holds.
export function releaseCreditMarker(
  marker: CreditMarker | null | undefined
): void {
  if (marker == null) return;
  if (markers.get(marker.userId)?.token === marker.token) {
    markers.delete(marker.userId);
  }
}

export function resetCreditMarkers(): void {
  markers.clear();
}
