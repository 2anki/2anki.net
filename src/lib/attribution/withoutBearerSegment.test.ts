import { withoutBearerSegment } from './withoutBearerSegment';

describe('withoutBearerSegment', () => {
  it.each([
    ['/s/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['/S/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10/', '/s/'],
    ['/users/r/9f3a2b1c8d7e6f5a4b3c2d1e', '/users/r/'],
    ['/Users/R/9f3a2b1c8d7e6f5a4b3c2d1e/extra', '/users/r/'],
  ])('keeps only the route prefix of %s', (path, expected) => {
    expect(withoutBearerSegment(path)).toBe(expected);
  });

  it.each([
    '/',
    '/pdf-to-anki',
    '/mcp',
    '/s',
    '/share/abc',
    '/users',
    'google',
  ])('returns %s as it was', (path) => {
    expect(withoutBearerSegment(path)).toBe(path);
  });
});
