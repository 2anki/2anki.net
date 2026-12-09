import { describe, expect, it } from 'vitest';
import { isIosDevice } from './isIosDevice';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const IPAD_LEGACY =
  'Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1';
const MAC_SAFARI =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const WINDOWS_TOUCH =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

describe('isIosDevice', () => {
  it.each([
    ['an iPhone', { userAgent: IPHONE, maxTouchPoints: 5 }, true],
    ['an iPad with an iPad user agent', { userAgent: IPAD_LEGACY }, true],
    [
      'an iPad that reports itself as a Mac',
      { userAgent: MAC_SAFARI, maxTouchPoints: 5 },
      true,
    ],
    ['a Mac', { userAgent: MAC_SAFARI, maxTouchPoints: 0 }, false],
    ['a Mac with no touch reading', { userAgent: MAC_SAFARI }, false],
    ['an Android phone', { userAgent: ANDROID, maxTouchPoints: 5 }, false],
    [
      'a Windows touch laptop',
      { userAgent: WINDOWS_TOUCH, maxTouchPoints: 10 },
      false,
    ],
  ])('says %s is iOS: %s', (_label, nav, expected) => {
    expect(isIosDevice(nav)).toBe(expected);
  });
});
