import { describe, expect, it } from 'vitest';
import { pageKeyFromPathname } from './pageKeyFromPathname';

describe('pageKeyFromPathname', () => {
  it.each([
    ['/notion-to-anki', 'notion-to-anki'],
    ['/convert/photo-to-anki', 'convert-photo-to-anki'],
    ['/convert/photo-to-anki/', 'convert-photo-to-anki'],
    ['/usmle-anki/', 'usmle-anki'],
  ])('maps %s to %s', (pathname, key) => {
    expect(pageKeyFromPathname(pathname)).toBe(key);
  });
});
