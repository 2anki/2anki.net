import { describe, expect, it } from 'vitest';
import {
  SUPPORTED_LANGUAGES,
  type SupportedLanguage,
} from './supportedLanguages';

type Json = Record<string, unknown>;

const namespaces = import.meta.glob('./locales/*/*.json', {
  eager: true,
}) as Record<string, { default: Json }>;

function valueAt(lang: string, namespace: string, path: string[]): string {
  let node: unknown = namespaces[`./locales/${lang}/${namespace}.json`].default;
  for (const key of path) {
    node = (node as Json)[key];
  }
  if (typeof node !== 'string') {
    throw new TypeError(`${lang}/${namespace}:${path.join('.')} is missing`);
  }
  return node;
}

const CONSENT_LINES: Array<[string, string[]]> = [
  ['common', ['modals', 'consent', 'title']],
  ['common', ['modals', 'consent', 'body']],
  ['common', ['modals', 'consent', 'photoTitle']],
  ['common', ['modals', 'consent', 'photoBody']],
  ['common', ['modals', 'consent', 'noteTypeTitle']],
  ['common', ['modals', 'consent', 'noteTypeBody']],
  ['cardoptions', ['options', 'image-quiz-html-to-anki', 'description']],
  ['homepage', ['faq', 'claudeAnswer']],
];

const NOTHING_WAS_SENT: Record<SupportedLanguage, string> = {
  en: 'Nothing was sent',
  de: 'nichts gesendet',
  es: 'No se envió nada',
  fr: 'Rien n’a été envoyé',
  it: 'Non è stato inviato nulla',
  ja: '何も送信されず',
  nl: 'niets verstuurd',
  pl: 'Nic nie zostało wysłane',
  pt: 'Nada foi enviado',
  ru: 'Ничего не отправлено',
  zh: '没有发送任何内容',
  ar: 'لم يُرسَل شيء',
};

describe('AI consent copy names the chosen provider', () => {
  describe.each(SUPPORTED_LANGUAGES)('%s', (lang) => {
    it.each(CONSENT_LINES)(
      '%s %j takes the provider as {{provider}}, never a fixed company',
      (namespace, path) => {
        const line = valueAt(lang, namespace, path);

        expect(line).toContain('{{provider}}');
        expect(line).not.toMatch(/Anthropic|Claude|OpenAI/);
      }
    );
  });
});

describe('AI consent buttons', () => {
  describe.each(SUPPORTED_LANGUAGES)('%s', (lang) => {
    it.each(['agree', 'toContinue'])('has modals.consent.%s', (key) => {
      expect(
        valueAt(lang, 'common', ['modals', 'consent', key]).trim()
      ).not.toBe('');
    });
  });
});

describe('Word question copy when the provider changed', () => {
  it.each([...SUPPORTED_LANGUAGES])(
    '%s says nothing was sent, as elsewhere, and quotes the AI option',
    (lang) => {
      const form = ['upload', 'form'];
      const tryAgain = valueAt(lang, 'common', [
        ...form,
        'claudeResendProviderChanged',
      ]);
      const chooseAgain = valueAt(lang, 'common', [
        ...form,
        'claudeResendChooseAgain',
      ]);
      const nothingSent = /^[^.。]*[.。]/.exec(tryAgain)?.[0];

      expect(/^[^.。]*[.。]/.exec(chooseAgain)?.[0]).toBe(nothingSent);
      expect(chooseAgain).toContain('{{provider}}');
      expect(chooseAgain).toMatch(/["„«“「]\s?\{\{option\}\}\s?["“”»」]/);
    }
  );
});

describe('AI provider refusal copy', () => {
  describe.each(SUPPORTED_LANGUAGES)('%s', (lang) => {
    const uploadDetail = () =>
      valueAt(lang, 'errors', ['upload', 'ai_provider_unavailable', 'detail']);
    const chatLine = () =>
      valueAt(lang, 'chat', ['errors', 'aiProviderUnavailable']);

    it('does not say nothing was sent, which is false once the provider answered', () => {
      expect(uploadDetail()).not.toContain(NOTHING_WAS_SENT[lang]);
      expect(chatLine()).not.toContain(NOTHING_WAS_SENT[lang]);
    });

    it('words chat and upload the same way', () => {
      expect(chatLine()).toContain(uploadDetail());
    });

    it('words a changed provider on a restart as on My decks', () => {
      const changed = valueAt(lang, 'chat', ['errors', 'aiProviderChanged']);
      const upload = ['upload', 'ai_provider_changed'];

      expect(changed).toContain(valueAt(lang, 'errors', [...upload, 'title']));
      expect(changed).toContain(valueAt(lang, 'errors', [...upload, 'detail']));
    });
  });
});

describe('account page OpenAI line', () => {
  it.each([...SUPPORTED_LANGUAGES])(
    '%s names the maker and no processing region',
    (lang) => {
      const anthropicLine = valueAt(lang, 'account', [
        'aiProvider',
        'detail',
        'anthropic',
      ]);
      const makerSentence = /^[^.。]*[.。]/.exec(anthropicLine)?.[0] ?? '';

      expect(valueAt(lang, 'account', ['aiProvider', 'detail', 'openai'])).toBe(
        makerSentence.replace('Anthropic', 'OpenAI')
      );
    }
  );
});
