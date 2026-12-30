import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadDoc } from './loader';
import { NON_ENGLISH_LANGUAGES } from '../../lib/i18n/supportedLanguages';

const LANGUAGES_WITHOUT_TRANSLATED_DOCS = NON_ENGLISH_LANGUAGES.filter(
  (language) => language !== 'de'
);

const CLAUDE_DIRECTORY_LISTING =
  'https://claude.ai/directory/ea082a6a-58ae-49d8-a8f2-c3d72fa8af35';
const SERVER_ADDRESS = 'https://2anki.net/mcp';
const CUSTOM_CONNECTOR_STEP = /Add custom connector/i;

const guides = import.meta.glob(
  [
    './content/start-here/use-in-claude.md',
    './content/de/start-here/use-in-claude.md',
  ],
  { query: '?raw', import: 'default', eager: true }
) as Record<string, string>;

function claudeSection(body: string): string {
  const start = body.search(/^## (Connect to Claude|Mit Claude verbinden)$/m);
  expect(start).toBeGreaterThan(-1);
  const rest = body.slice(start + 3);
  const end = rest.search(/^## /m);
  return end === -1 ? rest : rest.slice(0, end);
}

function troubleshootingSection(body: string): string {
  const start = body.search(
    /^## (If something fails|Wenn etwas fehlschlägt)$/m
  );
  expect(start).toBeGreaterThan(-1);
  return body.slice(start);
}

describe('the Claude setup guide leads with the connector directory', () => {
  const entries = Object.entries(guides);

  it('covers the English and German guide', () => {
    expect(entries).toHaveLength(2);
  });

  it.each(entries)(
    '%s shows the setup video with its poster in the Claude section only',
    (_path, body) => {
      const section = claudeSection(body);
      expect(section).toContain('https://www.youtube.com/embed/XKSDJBa8zas');
      expect(section).toContain('/docs-assets/claude-video-thumbnail.jpg');
      expect(body.match(/<iframe/g)).toHaveLength(1);
    }
  );

  it.each(entries)('%s links the 2anki directory listing', (_path, body) => {
    expect(claudeSection(body)).toContain(CLAUDE_DIRECTORY_LISTING);
  });

  it.each(entries)(
    '%s no longer asks Claude users to add a custom connector',
    (_path, body) => {
      expect(claudeSection(body)).not.toMatch(CUSTOM_CONNECTOR_STEP);
    }
  );

  it.each(entries)(
    '%s keeps the server address as the fallback for other clients',
    (_path, body) => {
      expect(claudeSection(body)).toContain(SERVER_ADDRESS);
    }
  );

  it.each(entries)('%s uses no dashes as punctuation', (_path, body) => {
    expect(body.split('\n').filter((line) => /[—–]/.test(line))).toEqual([]);
  });

  it.each(entries)(
    '%s sends a broken connection back to the directory to reconnect',
    (_path, body) => {
      expect(troubleshootingSection(body)).toContain(CLAUDE_DIRECTORY_LISTING);
    }
  );
});

describe('readers without a translated Claude guide', () => {
  it.each(LANGUAGES_WITHOUT_TRANSLATED_DOCS)(
    'serves %s readers the English guide with the directory listing',
    (language) => {
      const doc = loadDoc('start-here/use-in-claude', language);
      expect(doc?.sourcePath).toBe(
        'web/src/pages/DocsPage/content/start-here/use-in-claude.md'
      );
      expect(claudeSection(doc?.body ?? '')).toContain(
        CLAUDE_DIRECTORY_LISTING
      );
    }
  );
});

describe('llms.txt points assistants at the Claude directory listing', () => {
  const llms = readFileSync(
    resolve(__dirname, '../../../public/llms.txt'),
    'utf8'
  );

  it('names the directory listing and keeps the server address', () => {
    expect([
      llms.includes(CLAUDE_DIRECTORY_LISTING),
      llms.includes(SERVER_ADDRESS),
    ]).toEqual([true, true]);
  });
});

const CHATGPT_LISTING =
  'https://chatgpt.com/plugins/plugin_asdk_app_6ade511a47408191aa79055227166afe';

describe('the ChatGPT setup steps lead with the plugin listing', () => {
  it.each(Object.entries(guides))(
    '%s links the listing and drops developer mode',
    (_path, body) => {
      const start = body.search(
        /^## (Connect to ChatGPT|Mit ChatGPT verbinden)$/m
      );
      const section = body.slice(start, body.indexOf('\n## ', start + 3));
      expect(section).toContain(CHATGPT_LISTING);
      expect(body).not.toMatch(/developer mode|Entwicklermodus/i);
    }
  );

  it('names the listing in llms.txt', () => {
    const llms = readFileSync(
      resolve(__dirname, '../../../public/llms.txt'),
      'utf8'
    );
    expect(llms).toContain(CHATGPT_LISTING);
  });
});
