import { withoutBearerSegment } from './withoutBearerSegment';

describe('withoutBearerSegment with encoded slashes', () => {
  it.each([
    ['/s%2F0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['/s%2f0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['/s%252F0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['/users%2Fr%2F9f3a2b1c8d7e6f5a4b3c2d1e', '/users/r/'],
    ['/users%2F%2Fr/9f3a2b1c8d7e6f5a4b3c2d1e', '/users/r/'],
  ])('keeps only the route prefix of %s', (path, expected) => {
    expect(withoutBearerSegment(path)).toBe(expected);
  });

  it.each(['/pdf-to-anki%2Fguide', '/share%2Fabc'])(
    'returns %s as it was',
    (path) => {
      expect(withoutBearerSegment(path)).toBe(path);
    }
  );
});
