import { describe, expect, it } from 'vitest';
import { unpackedTooLargeStepKey } from './unpackedTooLargeStep';

describe('unpackedTooLargeStepKey', () => {
  it.each([
    ['slides.pptx', 'upload.unpackedTooLargeStep.pptx'],
    ['SLIDES.PPTX', 'upload.unpackedTooLargeStep.pptx'],
    ['notes.docx', 'upload.unpackedTooLargeStep.docx'],
    ['Export-1234.zip', 'errors:upload.zip_too_large.detail'],
    ['lecture.pdf', 'errors:upload.zip_too_large.detail'],
    ['pptx', 'errors:upload.zip_too_large.detail'],
    ['slides.pptx.zip', 'errors:upload.zip_too_large.detail'],
  ])('gives %s the step %s', (name, key) => {
    expect(unpackedTooLargeStepKey(name)).toBe(key);
  });

  it('gives the generic step when no file name is known', () => {
    expect(unpackedTooLargeStepKey(null)).toBe(
      'errors:upload.zip_too_large.detail'
    );
  });
});
