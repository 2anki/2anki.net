import { describe, expect, it } from 'vitest';

import { searchWithoutPageContent } from './searchWithoutPageContent';

describe('searchWithoutPageContent', () => {
  it.each([
    ['a search term', '?q=Organic%20Chemistry', ''],
    ['a page title', '?title=Organic%20Chemistry', ''],
    [
      'a title among other params',
      '?pageId=page-123&title=Organic%20Chemistry&returnTo=%2Ffavorites',
      '?pageId=page-123&returnTo=%2Ffavorites',
    ],
    ['no params', '', ''],
    ['params with no term', '?page=2', '?page=2'],
  ])('handles %s', (_label, search, expected) => {
    expect(searchWithoutPageContent(search)).toBe(expected);
  });
});
