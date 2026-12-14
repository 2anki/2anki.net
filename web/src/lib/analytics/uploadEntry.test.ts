import { describe, expect, it } from 'vitest';
import { isUploadPage, uploadPageOf } from './uploadEntry';

describe('uploadPageOf', () => {
  it.each([
    ['/', 'home'],
    ['', 'home'],
    ['/upload', 'upload'],
    ['/upload/', 'upload'],
    ['/answers/pdf-to-anki', 'answers'],
    ['/notion-to-anki', 'landing'],
    ['/pdf-zu-anki', 'landing'],
    ['/documentation/start-here/what-is-2anki', 'docs'],
    ['/documentation/start-here/what-is-2anki/', 'docs'],
  ])('names %j as %s', (pathname, page) => {
    expect(uploadPageOf(pathname)).toBe(page);
  });
});

describe('isUploadPage', () => {
  it.each(['home', 'upload', 'landing', 'answers', 'deck_tool', 'docs'])(
    'accepts %s',
    (page) => {
      expect(isUploadPage(page)).toBe(true);
    }
  );

  it.each(['/upload', 'toString', 42, null])('refuses %j', (page) => {
    expect(isUploadPage(page)).toBe(false);
  });
});
