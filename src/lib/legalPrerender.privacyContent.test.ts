import {
  CARD_MODEL_PROVIDER_IDS,
  type CardModelProviderId,
} from './claude/providers/CardModelProvider';
import { legalPrerenderFor } from './legalPrerender';

const SHELL = '<html><head></head><body><div id="root"></div></body></html>';

const SERVICE_PROVIDER_ROW: Record<CardModelProviderId, string> = {
  anthropic: 'Claude (Anthropic)',
  openai: 'OpenAI',
  gemini: 'Gemini (Google)',
  mistral: 'Mistral AI',
};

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

  it('lists Gemini as a service provider used only when a user picks it, with logging off', () => {
    const html = legalPrerenderFor('/documentation/reference/privacy', SHELL);

    expect(html).toContain('<td>Gemini (Google)</td>');
    expect(html).toContain(
      'used only when you pick Gemini as your AI provider on your account page'
    );
    expect(html).toContain('with request logging turned off');
    expect(html).toContain('may process them in any country');
    expect(html).toContain('https://aistudio.google.com/docs/terms');
  });

  it('lists Mistral as a service provider used only when a user picks it, hosted in the EU by default', () => {
    const html = legalPrerenderFor('/documentation/reference/privacy', SHELL);

    expect(html).toContain('<td>Mistral AI</td>');
    expect(html).toContain(
      'used only when you pick Mistral as your AI provider on your account page'
    );
    expect(html).toContain(
      "Mistral doesn't use 2anki's API calls to train its models"
    );
    expect(html).toContain('in the European Union by default');
    expect(html).toContain(
      'https://legal.mistral.ai/terms/data-processing-addendum'
    );
  });

  it('claims no zero data retention for Mistral', () => {
    const html =
      legalPrerenderFor('/documentation/reference/privacy', SHELL) ?? '';
    const mistralStart = html.indexOf('<td>Mistral AI</td>');
    expect(mistralStart).toBeGreaterThan(-1);
    const fromMistral = html.slice(mistralStart);
    const mistralRow = fromMistral.slice(0, fromMistral.indexOf('</tr>'));

    expect(mistralRow).toContain('keeps requests for a time to detect abuse');
    expect(mistralRow).not.toMatch(/zero data retention|doesn.{1,6}t keep/i);
  });

  it.each(CARD_MODEL_PROVIDER_IDS)(
    'names the %s card model provider in the service providers table',
    (providerId) => {
      const html = legalPrerenderFor('/documentation/reference/privacy', SHELL);

      expect(html).toContain(`<td>${SERVICE_PROVIDER_ROW[providerId]}</td>`);
    }
  );

  it('says a connector photo goes to the AI provider picked on the account, not only to Claude', () => {
    const html = legalPrerenderFor('/documentation/reference/privacy', SHELL);

    expect(html).toContain(
      'the photo goes to Claude to read it into cards, or to the AI provider you picked on your account page.'
    );
    expect(html).not.toContain('the photo is passed to Claude');
  });

  it('says AI content goes to another provider instead of Anthropic only for someone who picked it', () => {
    const html = legalPrerenderFor('/documentation/reference/privacy', SHELL);

    expect(html).toContain(
      'go to Claude (Anthropic), or to OpenAI, Gemini (Google) or Mistral AI if you picked one as your AI provider, to build your cards'
    );
  });
});
