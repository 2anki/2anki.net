import { describe, expect, it } from 'vitest';
import { formatMegabytes } from './formatMegabytes';

const MB = 1024 * 1024;

describe('formatMegabytes', () => {
  it.each([
    [500 * MB, 'en', '500'],
    [620.44 * MB, 'en', '620.4'],
    [1.96 * MB, 'en', '2'],
    [620.44 * MB, 'de', '620,4'],
  ])('shows %d bytes in %s as %s', (bytes, language, expected) => {
    expect(formatMegabytes(bytes, language)).toBe(expected);
  });
});
