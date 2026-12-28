import { withoutBearerSegment } from './withoutBearerSegment';

describe('withoutBearerSegment with encoded letters and backslashes', () => {
  it.each([
    ['/%73/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['/%2573/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['/%75sers/%72/9f3a2b1c8d7e6f5a4b3c2d1e', '/users/r/'],
    ['\\s\\0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['/users\\r\\9f3a2b1c8d7e6f5a4b3c2d1e', '/users/r/'],
    ['/s%2F%E0%A4%A', '/s/'],
  ])('keeps only the route prefix of %s', (path, expected) => {
    expect(withoutBearerSegment(path)).toBe(expected);
  });

  it.each(['/pdf-to-anki', '/%E0%A4%A', '/share%20deck', '/%73hare/abc'])(
    'returns %s as it was',
    (path) => {
      expect(withoutBearerSegment(path)).toBe(path);
    }
  );
});
