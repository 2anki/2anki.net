import { describe, expect, it } from 'vitest';

const CLAUDE_DIRECTORY_LISTING =
  'https://claude.ai/directory/ea082a6a-58ae-49d8-a8f2-c3d72fa8af35';

const guides = import.meta.glob(
  [
    './content/start-here/use-in-claude.md',
    './content/de/start-here/use-in-claude.md',
  ],
  { query: '?raw', import: 'default', eager: true }
) as Record<string, string>;

function claudeSection(body: string): string {
  const start = body.search(/^## (Connect to Claude|Mit Claude verbinden)$/m);
  const rest = body.slice(start + 3);
  const end = rest.search(/^## /m);
  return rest.slice(0, end);
}

describe('the Claude setup guide leads with the connector directory', () => {
  const entries = Object.entries(guides);

  it('covers the English and German guide', () => {
    expect(entries).toHaveLength(2);
  });

  it.each(entries)('%s links the 2anki directory listing', (_path, body) => {
    expect(claudeSection(body)).toContain(CLAUDE_DIRECTORY_LISTING);
  });

  it.each(entries)(
    '%s no longer asks Claude users to add a custom connector',
    (_path, body) => {
      expect(claudeSection(body)).not.toContain('Add custom connector');
    }
  );

  it.each(entries)(
    '%s keeps the server address as the fallback for other clients',
    (_path, body) => {
      expect(claudeSection(body)).toContain('https://2anki.net/mcp');
    }
  );
});
