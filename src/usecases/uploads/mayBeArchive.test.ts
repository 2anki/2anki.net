import { mayBeArchive } from './mayBeArchive';

describe('mayBeArchive', () => {
  it.each([
    [{ originalname: 'photos.zip' }, true],
    [{ originalname: 'photos.zip (1)' }, true],
    [{ originalname: 'export' }, true],
    [{ originalname: 'notes.md', key: 'uploads/abc.zip' }, true],
    [{ originalname: 'notes.md' }, false],
    [{ originalname: 'slide.png' }, false],
    [{ originalname: 'lecture.pdf', key: 'uploads/abc.pdf' }, false],
  ])('classifies %o as %s', (file, expected) => {
    expect(mayBeArchive(file)).toBe(expected);
  });
});
