import { describe, expect, it } from 'vitest';
import { uploadPageOf } from './uploadEntry';

describe('uploadPageOf', () => {
  it.each([
    ['/', 'home'],
    ['', 'home'],
    ['/upload', 'upload'],
    ['/upload/', 'upload'],
    ['/answers/pdf-to-anki', 'answers'],
    ['/notion-to-anki', 'landing'],
    ['/pdf-zu-anki', 'landing'],
  ])('names %j as %s', (pathname, page) => {
    expect(uploadPageOf(pathname)).toBe(page);
  });
});
