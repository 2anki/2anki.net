import { describe, expect, it } from 'vitest';

import { ANSWERS_PAGES, type AnswerConfig } from './answersConfig';

const CHATGPT_LISTING =
  'https://chatgpt.com/plugins/plugin_asdk_app_6ade511a47408191aa79055227166afe';

describe.each(['chatgpt-to-anki', 'claude-to-anki'])('%s', (slug) => {
  const page = ANSWERS_PAGES.get(slug) as AnswerConfig;
  const claims = [
    page.title,
    page.description,
    page.intro,
    page.uploadPrompt,
    ...page.sections.map((section) => section.body),
    ...(page.faqs ?? []).map((faq) => faq.a),
  ].join(' ');

  it('no longer asks ChatGPT users for developer mode', () => {
    expect(claims).not.toMatch(/developer mode/i);
  });
});

describe('the ChatGPT answer page', () => {
  it('gives the plugin listing in the setup steps', () => {
    const page = ANSWERS_PAGES.get('chatgpt-to-anki') as AnswerConfig;
    const steps = page.sections.find(
      (s) => s.heading === 'Add the connector and ask for cards'
    );
    expect(steps?.body).toContain(CHATGPT_LISTING);
  });
});
