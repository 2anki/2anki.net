import { describe, expect, it } from 'vitest';

const modules = import.meta.glob('./locales/*/common.json', {
  eager: true,
}) as Record<string, { default: Record<string, unknown> }>;

const namespaces = import.meta.glob('./locales/*/{common,account}.json', {
  eager: true,
}) as Record<string, { default: Record<string, unknown> }>;

const LANGS = [
  'en',
  'de',
  'es',
  'fr',
  'it',
  'ja',
  'nl',
  'pl',
  'pt',
  'ru',
  'zh',
];

const PLURAL_FORMS: Record<string, string[]> = {
  en: ['one', 'other'],
  de: ['one', 'other'],
  es: ['one', 'other'],
  fr: ['one', 'other'],
  it: ['one', 'other'],
  nl: ['one', 'other'],
  pt: ['one', 'other'],
  ja: ['other'],
  pl: ['one', 'few', 'many', 'other'],
  ru: ['one', 'few', 'many', 'other'],
  zh: ['other'],
};

const DASH_OR_ELLIPSIS = /[‒-―…]|\.\.\.|\s-\s/;

const PLAIN_KEYS = [
  'makingDeck',
  'makingDeckSlow',
  'fetching',
  'waitingForDeck',
  'waitingForDeckSignedIn',
  'stopWaiting',
  'liveConverting',
  'deckReady',
  'liveDeckReady',
  'savedToDownloads',
  'downloadRecoveredNote',
  'downloadRecoveredNoteAnon',
  'downloadDeck',
  'makeAnother',
  'feedbackLabel',
  'sampleSuccessNote',
  'convertYourOwn',
  'mcqPreviewHeading',
  'mcqAnswerNote',
  'mcqSkippedHint',
  'multipleChoice',
  'mcqSkipped',
  'download',
  'downloadAll',
  'linksExpire',
  'makeMore',
  'errorTitle',
  'liveError',
  'tryAgain',
  'talkItThrough',
  'hideChat',
  'chatAbout',
  'chatFileFallback',
  'chatPanelAriaNoFile',
  'chatPrompt',
  'chatPromptNoFile',
  'apkgRejectBody',
  'folderTooBig',
  'folderEmpty',
  'folderFailed',
  'networkErrorLargeBody',
  'driveHint',
  'emptyMarkdownLossy',
  'lockedHint',
];

const PLURAL_KEYS = [
  'liveDeckReadyCount',
  'fileCount',
  'creditsUsed',
  'decksReady',
  'mcqSummary',
];

function uploadForm(lang: string): Record<string, unknown> {
  const common = modules[`./locales/${lang}/common.json`].default;
  const upload = common.upload as Record<string, unknown>;
  return upload.form as Record<string, unknown>;
}

function viewStrings(lang: string): Array<[string, string]> {
  const form = uploadForm(lang);
  const plain = PLAIN_KEYS.map((key): [string, unknown] => [key, form[key]]);
  const plural = PLURAL_KEYS.flatMap((key) =>
    PLURAL_FORMS[lang].map((form_): [string, unknown] => [
      `${key}_${form_}`,
      form[`${key}_${form_}`],
    ])
  );
  return [...plain, ...plural].map(([key, value]) => [key, String(value)]);
}

const OTHER_UPLOAD_PAGE_STRINGS: Array<[string, string]> = [
  ['account', 'createAccount.cta'],
  ['account', 'createAccount.ctaNotKept'],
  ['account', 'createAccount.body'],
  ['account', 'createAccount.bodyNoName'],
  ['common', 'upload.page.aiOnBody'],
  ['common', 'upload.page.aiAnonIntro'],
  ['common', 'upload.explore.photoBody'],
  ['common', 'upload.validation.markdown.body'],
  ['common', 'upload.validation.markdownZip.body'],
];

function otherUploadPageStrings(lang: string): Array<[string, string]> {
  return OTHER_UPLOAD_PAGE_STRINGS.map(([namespace, path]) => {
    const root = namespaces[`./locales/${lang}/${namespace}.json`].default;
    const value = path
      .split('.')
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown>)[part],
        root
      );
    return [path, String(value)];
  });
}

describe('upload converting, success and error copy', () => {
  it.each(LANGS)('%s defines every string the three views show', (lang) => {
    const form = uploadForm(lang);
    const missing = [
      ...PLAIN_KEYS.filter((key) => typeof form[key] !== 'string'),
      ...PLURAL_KEYS.flatMap((key) =>
        PLURAL_FORMS[lang]
          .map((suffix) => `${key}_${suffix}`)
          .filter((key_) => typeof form[key_] !== 'string')
      ),
    ];
    expect(missing).toEqual([]);
  });

  it.each(LANGS)('%s uses no dash or ellipsis in those strings', (lang) => {
    const offending = viewStrings(lang).filter(([, value]) =>
      DASH_OR_ELLIPSIS.test(value)
    );
    expect(offending).toEqual([]);
  });

  it.each(LANGS)(
    '%s keeps {{count}} in every form of the deck-ready line',
    (lang) => {
      const form = uploadForm(lang);
      for (const suffix of PLURAL_FORMS[lang]) {
        expect(form[`liveDeckReadyCount_${suffix}`]).toContain('{{count}}');
        expect(form[`fileCount_${suffix}`]).toContain('{{count}}');
      }
    }
  );

  it.each(LANGS)('%s keeps the file tag in the chat context line', (lang) => {
    expect(uploadForm(lang).chatAbout).toContain('<file/>');
  });

  it('reads the deck-ready line in English with a colon', () => {
    const form = uploadForm('en');
    expect(form.liveDeckReadyCount_other).toBe(
      'Your deck is ready: {{count}} cards.'
    );
    expect(form.liveDeckReadyCount_one).toBe(
      'Your deck is ready: {{count}} card.'
    );
  });

  it('titles the error view with what failed', () => {
    expect(uploadForm('en').errorTitle).toBe("We couldn't make this deck");
  });

  it.each(LANGS)(
    '%s uses no dash or ellipsis in the guest card and the rest of the upload page',
    (lang) => {
      const offending = otherUploadPageStrings(lang).filter(([, value]) =>
        DASH_OR_ELLIPSIS.test(value)
      );
      expect(offending).toEqual([]);
    }
  );

  it('says in English that big exports take longer', () => {
    expect(uploadForm('en').makingDeckSlow).toBe(
      'Big exports take longer. Keep this tab open.'
    );
  });
});
