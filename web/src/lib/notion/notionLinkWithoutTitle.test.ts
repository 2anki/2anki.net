import { describe, expect, it } from 'vitest';

import {
  notionLinkWithoutTitle,
  notionPageLink,
} from './notionLinkWithoutTitle';

const PAGE_ID = '0123456789abcdef0123456789abcdef';
const DASHED_PAGE_ID = '01234567-89ab-cdef-0123-456789abcdef';

describe('notionPageLink', () => {
  it.each([
    ['an id without dashes', PAGE_ID],
    ['a dashed id', DASHED_PAGE_ID],
    ['an upper-case id', PAGE_ID.toUpperCase()],
  ])('links %s on notion.so', (_case, id) => {
    expect(notionPageLink(id)).toBe(`https://www.notion.so/${PAGE_ID}`);
  });
});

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
      'a URL with a query naming the page',
      `https://www.notion.so/Qzx-synthetic-page-${PAGE_ID}?title=Qzx`,
    ],
    [
      'a URL with a hash naming the page',
      `https://www.notion.so/Qzx-synthetic-page-${PAGE_ID}#Qzx-synthetic`,
    ],
    [
      'a public site workspace subdomain',
      `https://qzx-synthetic.notion.site/Qzx-synthetic-page-${PAGE_ID}`,
    ],
    [
      'a www.notion.com URL',
      `https://www.notion.com/Qzx-synthetic-page-${PAGE_ID}`,
    ],
    [
      'an app.notion.com URL',
      `https://app.notion.com/p/Qzx-synthetic-page-${PAGE_ID}`,
    ],
    [
      'a bare notion.so host',
      `https://notion.so/Qzx-synthetic-page-${PAGE_ID}`,
    ],
    [
      'a URL with a dashed page id',
      `https://www.notion.so/Qzx-synthetic-page-${DASHED_PAGE_ID}`,
    ],
    ['an id already without a slug', `https://www.notion.so/${PAGE_ID}`],
  ])('links %s by its page id alone', (_case, url) => {
    expect(notionLinkWithoutTitle(url)).toBe(
      `https://www.notion.so/${PAGE_ID}`
    );
  });

  it.each([
    ['a Notion URL with no page id', 'https://www.notion.so/Qzx-synthetic'],
    [
      'a URL on an unknown host',
      `https://example.com/Qzx-synthetic-${PAGE_ID}`,
    ],
    [
      'a host that only ends in notion.so',
      `https://evilnotion.so/Qzx-${PAGE_ID}`,
    ],
    [
      'a Notion host on another top-level domain',
      `https://www.notion.net/Qzx-${PAGE_ID}`,
    ],
    ['text that is not a URL', 'not a url'],
  ])('finds no title-free link for %s', (_case, url) => {
    expect(notionLinkWithoutTitle(url)).toBeNull();
  });
});
