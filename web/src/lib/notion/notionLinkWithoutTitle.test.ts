import { describe, expect, it } from 'vitest';

import { notionLinkWithoutTitle } from './notionLinkWithoutTitle';

const PAGE_ID = '0123456789abcdef0123456789abcdef';

describe('notionLinkWithoutTitle', () => {
  it.each([
    [
      'a page URL with a title slug',
      `https://www.notion.so/Qzx-synthetic-page-${PAGE_ID}`,
    ],
    [
      'a page URL in a named workspace',
      `https://www.notion.so/qzx-workspace/Qzx-synthetic-page-${PAGE_ID}`,
    ],
    [
      'a URL with a query and a block anchor',
      `https://www.notion.so/Qzx-synthetic-page-${PAGE_ID}?pvs=4#abc`,
    ],
    [
      'a public site URL',
      `https://qzx-synthetic.notion.site/Qzx-synthetic-page-${PAGE_ID}`,
    ],
    [
      'a bare notion.so host',
      `https://notion.so/Qzx-synthetic-page-${PAGE_ID}`,
    ],
    [
      'a URL with a dashed page id',
      'https://www.notion.so/Qzx-synthetic-page-01234567-89ab-cdef-0123-456789abcdef',
    ],
    ['an id already without a slug', `https://www.notion.so/${PAGE_ID}`],
  ])('links %s by its page id alone', (_case, url) => {
    expect(notionLinkWithoutTitle(url)).toBe(
      `https://www.notion.so/${PAGE_ID}`
    );
  });

  it.each([
    ['a Notion URL with no page id', 'https://www.notion.so/Qzx-synthetic'],
    ['a URL on another host', `https://example.com/Qzx-synthetic-${PAGE_ID}`],
    [
      'a host that only ends in notion.so',
      `https://evilnotion.so/Qzx-${PAGE_ID}`,
    ],
    ['text that is not a URL', 'not a url'],
  ])('leaves %s as it is', (_case, url) => {
    expect(notionLinkWithoutTitle(url)).toBe(url);
  });
});
