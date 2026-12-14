interface BrowserNavigator {
  userAgent: string;
  standalone?: boolean;
}

export type InAppBrowserPlatform = 'ios' | 'android';

const APP_TOKENS =
  /FBAN|FBAV|FB_IAB|Instagram|LinkedInApp|Line\/|musical_ly|BytedanceWebview|Snapchat|MicroMessenger|Pinterest/;

// Google refuses sign-in from embedded WebViews (disallowed_useragent). An iOS
// WebView drops the Safari/ token every real iOS browser sends; an Android
// WebView adds "; wv)". A page saved to the iPhone home screen looks like a
// WebView but is not one.
export function inAppBrowserPlatform(
  nav: BrowserNavigator | undefined = globalThis.navigator as
    | BrowserNavigator
    | undefined
): InAppBrowserPlatform | null {
  if (nav == null || nav.standalone === true) return null;
  const ua = nav.userAgent;
  if (/Android/.test(ua)) {
    return /; wv\)/.test(ua) || APP_TOKENS.test(ua) ? 'android' : null;
  }
  if (/iPhone|iPad|iPod/.test(ua) && /AppleWebKit/.test(ua)) {
    return !/Safari\//.test(ua) || APP_TOKENS.test(ua) ? 'ios' : null;
  }
  return null;
}
