import type { ListBlockChildrenResponse } from '@notionhq/client/build/src/api-endpoints';

import { isCheaperToRefetchMedia } from './isCheaperToRefetchMedia';

const NOW = Date.parse('2026-01-02T12:00:00.000Z');

const listOf = (...blocks: object[]): ListBlockChildrenResponse =>
  ({ results: blocks }) as unknown as ListBlockChildrenResponse;

const hostedImage = (expiry_time?: string) => ({
  type: 'image',
  image: { type: 'file', file: { url: 'https://example.com/a', expiry_time } },
});

describe('isCheaperToRefetchMedia', () => {
  test.each([
    ['a link that expires this very moment', '2026-01-02T12:00:00.000Z', true],
    ['a link with a second left', '2026-01-02T12:00:01.000Z', false],
    ['a link without an expiry time', undefined, false],
    ['a link with a blank expiry time', '', false],
  ])('judges %s', (_label, expiry, expected) => {
    expect(isCheaperToRefetchMedia(listOf(hostedImage(expiry)), NOW)).toBe(
      expected
    );
  });

  test('skips a block Notion returned without its content', () => {
    expect(
      isCheaperToRefetchMedia(listOf({ object: 'block', id: 'partial' }), NOW)
    ).toBe(false);
  });
});
