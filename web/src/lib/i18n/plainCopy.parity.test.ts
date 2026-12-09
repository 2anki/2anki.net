import { describe, expect, it } from 'vitest';

import ankiToNotionCopy from '../../pages/LandingPage/copy/ankiToNotion';
import mcatCopy from '../../pages/LandingPage/copy/mcat';
import nclexCopy from '../../pages/LandingPage/copy/nclex';
import step1Copy from '../../pages/LandingPage/copy/step1';
import usmleCopy from '../../pages/LandingPage/copy/usmle';

type Tree = Record<string, unknown>;

const LANGS = ['en', 'de', 'es', 'fr', 'it', 'ja', 'nl', 'pl', 'pt', 'ru'];

const files = import.meta.glob('./locales/*/{common,marketing,landing}.json', {
  eager: true,
}) as Record<string, { default: Tree }>;

function namespace(lang: string, ns: string): Tree {
  return files[`./locales/${lang}/${ns}.json`].default;
}

function lookup(tree: Tree, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, key) =>
        node != null && typeof node === 'object'
          ? (node as Tree)[key]
          : undefined,
      tree
    );
}

function leaves(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (node != null && typeof node === 'object') {
    return Object.values(node as Tree).flatMap(leaves);
  }
  return [];
}

const ENGLISH: Record<string, string> = {
  'common:home.howItWorks.steps.convert.body':
    'Each Notion toggle becomes a card, and in a Word file each heading becomes a card front. Images, audio, and code blocks come across too.',
  'common:downloads.subtitle':
    "Decks you've made, including ones still building. Download a finished deck and open the .apkg in Anki.",
  'common:downloads.emailVerified': 'Email verified.',
  'marketing:about.subtitle':
    '2anki turns Notion pages and files into Anki decks. The project is open source.',
  'marketing:about.heroBody':
    "Keep writing notes where you already do, in Notion or a file. 2anki makes the cards from them, so you don't copy notes into Anki one card at a time.",
  'marketing:about.philosophyPrefix':
    '2anki does not replace Anki. It makes the decks, and Anki schedules your reviews. If you want a different spaced repetition system, check out ',
  'marketing:contact.subtitle':
    'Report a conversion problem, ask a billing question, or send feedback.',
  'marketing:nativeApp.feature3Title': 'Your files in, an .apkg out',
  'marketing:nativeApp.step3Body':
    'Export the deck as an .apkg file and open it in Anki to study.',
  'marketing:nativeApp.faq3A':
    'No. 2anki makes the deck, and Anki schedules your reviews. The app exports a standard .apkg file that you open in Anki.',
  'marketing:nativeApp.finalTitle': 'Turn your files into Anki decks',
  'landing:pages.anki-to-notion.h1': 'Import Anki decks into Notion',
  'landing:pages.mcat-anki.subhead':
    'Drop a PDF or Notion export of your content-review notes — amino acids, orgo reactions, psych and soc terms. Each Notion toggle becomes a card, and the text of a PDF becomes question-and-answer cards, so every card comes from your notes.',
  'landing:pages.nclex-anki.subhead':
    'Drop a PDF or Notion export of your Saunders, UWorld, or ATI notes — lab values, med suffixes, priority and delegation. Each Notion toggle becomes a card, and a Notion table of lab values becomes one card per row.',
  'landing:pages.step1-anki.subhead':
    'Upload your annotated First Aid pages, Pathoma outlines, or lecture PDFs. 2anki makes each card from the text in your file, and in a text slide PDF the slide title goes on the front with its bullets on the back.',
  'landing:pages.usmle-anki.subhead':
    'Upload lecture slides, First Aid exports, or any PDF. In a text slide PDF, each slide becomes a card, with the slide title on the front and its bullets on the back.',
};

function value(lang: string, key: string): unknown {
  const [ns, path] = key.split(':');
  return lookup(namespace(lang, ns), path);
}

describe('plain copy that replaced the repeated slogan', () => {
  it.each(Object.entries(ENGLISH))('en %s reads as written', (key, text) => {
    expect(value('en', key)).toBe(text);
  });

  it.each(LANGS)('%s fills every rewritten key', (lang) => {
    for (const key of Object.keys(ENGLISH)) {
      const translated = value(lang, key);
      expect(typeof translated).toBe('string');
      expect((translated as string).trim().length).toBeGreaterThan(0);
    }
  });

  it.each(LANGS)(
    '%s no longer has the home badge that repeated the hero subtitle',
    (lang) => {
      expect(value(lang, 'common:home.hero.aiBadgeIntro')).toBeUndefined();
    }
  );

  it('names the card qualities once across the English home page strings', () => {
    const home = leaves(lookup(namespace('en', 'common'), 'home'));
    expect(home.filter((text) => /atomic|no empty backs/i.test(text))).toEqual([
      "Drop a Notion page and get a deck you don't have to fix: proper cloze, atomic cards, the right note types. PDF, Quizlet, Markdown, HTML, and CSV too.",
    ]);
  });

  it.each(LANGS)(
    '%s keeps the About philosophy prefix open for the SuperMemo link',
    (lang) => {
      const prefix = value(lang, 'marketing:about.philosophyPrefix') as string;
      expect(prefix).not.toMatch(/[.。]\s*$/);
    }
  );

  it.each([
    [ankiToNotionCopy.h1, 'landing:pages.anki-to-notion.h1'],
    [mcatCopy.subhead, 'landing:pages.mcat-anki.subhead'],
    [nclexCopy.subhead, 'landing:pages.nclex-anki.subhead'],
    [step1Copy.subhead, 'landing:pages.step1-anki.subhead'],
    [usmleCopy.subhead, 'landing:pages.usmle-anki.subhead'],
  ])(
    'prerendered copy %s matches the English locale string',
    (copyText, key) => {
      expect(copyText).toBe(value('en', key));
    }
  );
});
