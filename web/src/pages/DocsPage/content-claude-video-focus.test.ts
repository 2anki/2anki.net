import { describe, expect, it } from 'vitest';

const guides = import.meta.glob(
  [
    './content/start-here/use-in-claude.md',
    './content/de/start-here/use-in-claude.md',
  ],
  { query: '?raw', import: 'default', eager: true }
) as Record<string, string>;

describe('the setup video poster in the Claude guide', () => {
  it('covers the English and German guide', () => {
    expect(Object.keys(guides)).toHaveLength(2);
  });

  it.each(Object.entries(guides))(
    '%s outlines the poster link for keyboard users',
    (_path, body) => {
      expect(body).toContain(
        'a:focus-visible{outline:3px solid #fff;outline-offset:-3px}'
      );
    }
  );
});
