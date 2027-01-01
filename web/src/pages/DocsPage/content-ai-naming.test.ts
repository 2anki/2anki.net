import { describe, expect, it } from 'vitest';

const pages = import.meta.glob('./content/**/*.{md,mdx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const PAGES_NAMING_CLAUDE = [
  './content/de/reference/mcp.md',
  './content/de/reference/self-hosting.md',
  './content/de/start-here/use-in-claude.md',
  './content/reference/mcp.md',
  './content/reference/privacy.md',
  './content/reference/self-hosting.md',
  './content/start-here/use-in-claude.md',
];

describe('docs name Claude only for the connector, the API key and the privacy policy', () => {
  it('reads the English and German docs', () => {
    expect(Object.keys(pages)).toEqual(
      expect.arrayContaining([
        './content/help/limits.md',
        './content/de/help/limits.md',
      ])
    );
  });

  it('says AI, not Claude, on every other page', () => {
    const naming = Object.entries(pages)
      .filter(([, body]) => body.includes('Claude'))
      .map(([path]) => path)
      .sort();

    expect(naming).toEqual(PAGES_NAMING_CLAUDE);
  });

  it.each(Object.entries(pages))(
    '%s never calls the feature Claude AI',
    (_path, body) => {
      expect(body).not.toMatch(/Claude[ -](AI|KI)/);
    }
  );
});
