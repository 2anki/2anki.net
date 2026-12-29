import { describe, expect, it } from 'vitest';
import { largestFileName, oversizedUploadStepKey } from './oversizedUploadStep';

describe('oversizedUploadStepKey', () => {
  it.each([
    ['lecture.pdf', 'upload.oversizedStep.pdf'],
    ['LECTURE.PDF', 'upload.oversizedStep.pdf'],
    ['Export-1234.zip', 'upload.oversizedStep.zip'],
    ['notes.docx', 'upload.oversizedStep.office'],
    ['slides.pptx', 'upload.oversizedStep.office'],
    ['page.html', 'errors:upload.too_large.detail'],
    ['cards.csv', 'errors:upload.too_large.detail'],
    ['no-extension', 'errors:upload.too_large.detail'],
    ['archive.pdf.html', 'errors:upload.too_large.detail'],
  ])('gives %s the step %s', (name, key) => {
    expect(oversizedUploadStepKey(name)).toBe(key);
  });

  it('gives the generic step when no file name is known', () => {
    expect(oversizedUploadStepKey(null)).toBe('errors:upload.too_large.detail');
  });
});

describe('largestFileName', () => {
  const sized = (name: string, size: number) => {
    const file = new File(['x'], name);
    Object.defineProperty(file, 'size', { value: size });
    return file;
  };

  it('names the largest file of a drop', () => {
    expect(
      largestFileName([
        sized('notes.md', 10),
        sized('scans.pdf', 500),
        sized('cards.csv', 20),
      ])
    ).toBe('scans.pdf');
  });

  it('names no file when nothing was picked', () => {
    expect(largestFileName([])).toBeNull();
  });
});
