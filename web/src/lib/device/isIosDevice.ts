interface DeviceNavigator {
  userAgent: string;
  maxTouchPoints?: number;
}

// iPadOS Safari reports itself as a Mac, so a Mac user agent with a touch
// screen is an iPad: no Mac has more than one touch point.
export function isIosDevice(
  nav: DeviceNavigator | undefined = globalThis.navigator
): boolean {
  if (nav == null) return false;
  if (/iPhone|iPad|iPod/.test(nav.userAgent)) return true;
  return /Macintosh/.test(nav.userAgent) && (nav.maxTouchPoints ?? 0) > 1;
}
