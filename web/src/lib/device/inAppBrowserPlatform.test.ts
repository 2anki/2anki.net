import { describe, expect, it } from 'vitest';
import { inAppBrowserPlatform } from './inAppBrowserPlatform';

const IOS_WEBKIT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';

describe('inAppBrowserPlatform', () => {
  it.each([
    ['Instagram on iPhone', `${IOS_WEBKIT} Mobile/15E148 Instagram 360.0.0.0`],
    [
      'Facebook on iPhone',
      `${IOS_WEBKIT} Mobile/15E148 [FBAN/FBIOS;FBAV/480.0.0.0]`,
    ],
    ['an unnamed app on iPhone', `${IOS_WEBKIT} Mobile/15E148`],
    [
      'an unnamed app on iPad',
      'Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    ],
  ])('names %s as an iOS in-app browser', (_label, userAgent) => {
    expect(inAppBrowserPlatform({ userAgent })).toBe('ios');
  });

  it.each([
    [
      'an Android WebView',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36',
    ],
    [
      'Instagram on Android',
      'Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 Instagram 360.0.0.0 Android',
    ],
    [
      'Facebook on Android without the wv token',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/480.0.0.0;]',
    ],
  ])('names %s as an Android in-app browser', (_label, userAgent) => {
    expect(inAppBrowserPlatform({ userAgent })).toBe('android');
  });

  it.each([
    [
      'Safari on iPhone',
      `${IOS_WEBKIT} Version/18.5 Mobile/15E148 Safari/604.1`,
    ],
    [
      'Chrome on iPhone',
      `${IOS_WEBKIT} CriOS/131.0.0.0 Mobile/15E148 Safari/604.1`,
    ],
    [
      'the Google app on iPhone',
      `${IOS_WEBKIT} GSA/350.0.0 Mobile/15E148 Safari/604.1`,
    ],
    [
      'Chrome on Android',
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    ],
    [
      'Samsung Internet',
      'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
    ],
    [
      'Safari on a Mac',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
    ],
    [
      'Chrome on Windows',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    ],
  ])('leaves %s alone', (_label, userAgent) => {
    expect(inAppBrowserPlatform({ userAgent })).toBeNull();
  });

  it('leaves 2anki saved to the iPhone home screen alone', () => {
    expect(
      inAppBrowserPlatform({
        userAgent: `${IOS_WEBKIT} Mobile/15E148`,
        standalone: true,
      })
    ).toBeNull();
  });

  it('returns null without a navigator', () => {
    expect(inAppBrowserPlatform(undefined)).toBeNull();
  });
});
