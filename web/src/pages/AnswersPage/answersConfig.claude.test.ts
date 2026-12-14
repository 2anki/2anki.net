import { describe, expect, it } from 'vitest';

import { ANSWERS_PAGES, type AnswerConfig } from './answersConfig';

const CLAUDE_DIRECTORY_LISTING =
  'https://claude.ai/directory/ea082a6a-58ae-49d8-a8f2-c3d72fa8af35';

const claude = ANSWERS_PAGES.get('claude-to-anki') as AnswerConfig;

function sectionBody(heading: string): string {
  return claude.sections.find((s) => s.heading === heading)?.body ?? '';
}

function faqAnswer(question: string): string {
  return (claude.faqs ?? []).find((item) => item.q === question)?.a ?? '';
}

function everyClaim(): string[] {
  return [
    claude.description,
    claude.intro,
    ...claude.sections.map((section) => section.body),
    ...(claude.faqs ?? []).map((faq) => faq.a),
  ];
}

describe('the Claude answer page leads with the connector directory', () => {
  it('titles the page with the question searchers ask', () => {
    expect(claude.title).toBe(
      'Can Claude make Anki cards? Connect Claude to Anki | 2anki'
    );
  });

  it('offers an upload on the page for people without the connector', () => {
    expect(claude.uploadPrompt).toBe(
      'Already have notes? Drop a file here and get a deck without connecting anything.'
    );
  });

  it('names the directory in the summary and the intro', () => {
    expect([claude.description, claude.intro]).toEqual([
      expect.stringContaining("Claude's connector directory"),
      expect.stringContaining("Claude's connector directory"),
    ]);
  });

  it('gives the directory listing in the setup steps', () => {
    expect(sectionBody('Add the connector and ask for cards')).toContain(
      CLAUDE_DIRECTORY_LISTING
    );
  });

  it('answers the assistants question with the directory for Claude', () => {
    expect(faqAnswer('Which assistants work with the connector?')).toContain(
      'In Claude, connect 2anki from the connector directory'
    );
  });

  it('no longer tells Claude users to add a custom connector', () => {
    expect(
      everyClaim().filter((text) =>
        /Settings → Connectors|add a custom connector, and paste/i.test(text)
      )
    ).toEqual([]);
  });

  it('uses no dashes as punctuation', () => {
    expect(
      [
        ...everyClaim(),
        ...claude.relatedLinks.map((link) => link.label),
      ].filter((text) => /[—–]/.test(text))
    ).toEqual([]);
  });

  it('keeps the server address for clients outside Claude', () => {
    expect(sectionBody('Add the connector and ask for cards')).toContain(
      'https://2anki.net/mcp'
    );
  });
});
