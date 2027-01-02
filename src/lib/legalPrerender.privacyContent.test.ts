import { legalPrerenderFor } from './legalPrerender';

const SHELL = '<html><head></head><body><div id="root"></div></body></html>';

describe('legalPrerenderFor with the shipped privacy page', () => {
  it('states that inactive accounts are deleted after the warned date', () => {
    const html = legalPrerenderFor('/documentation/reference/privacy', SHELL);

    expect(html).toContain('names a deletion date at least 14 days away');
  });

  it('states how long the where-you-heard answer is kept and that deletion removes it', () => {
    const html = legalPrerenderFor('/documentation/reference/privacy', SHELL);

    expect(html).toContain(
      'kept with your account until you delete it. The line you add is never sent to analytics.'
    );
    expect(html).toContain('and your answer to where you heard about 2anki.');
  });

  it('lists OpenAI as a service provider used only when a user picks it, with storage off', () => {
    const html = legalPrerenderFor('/documentation/reference/privacy', SHELL);

    expect(html).toContain('<td>OpenAI</td>');
    expect(html).toContain(
      'used only when you pick OpenAI as your AI provider on your account page'
    );
    expect(html).toContain('<code>store: false</code>');
    expect(html).toContain('https://openai.com/enterprise-privacy/');
  });

  it('says AI content goes to OpenAI instead of Anthropic only for someone who picked it', () => {
    const html = legalPrerenderFor('/documentation/reference/privacy', SHELL);

    expect(html).toContain(
      'go to Claude (Anthropic), or to OpenAI if you picked it as your AI provider, to build your cards'
    );
  });
});
