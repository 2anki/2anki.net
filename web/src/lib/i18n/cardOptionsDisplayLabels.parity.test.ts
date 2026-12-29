import { describe, expect, it } from 'vitest';
import { TEXT_COLOR_SWATCHES } from '../textColorSwatches';
import { TEXT_ALIGN_OPTIONS } from '../textAlignOptions';

type Labels = Record<string, string>;

interface ChromeStrings {
  textColor: { swatches: Labels };
  textAlign: { options: Labels };
  cloze: { lines: Labels };
}

interface CommonStrings {
  cardOptions: { tts: { dontSpeak: string; languages: Labels } };
}

const chromeModules = import.meta.glob('./locales/*/chrome.json', {
  eager: true,
}) as Record<string, { default: ChromeStrings }>;

const commonModules = import.meta.glob('./locales/*/common.json', {
  eager: true,
}) as Record<string, { default: CommonStrings }>;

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
const NON_ENGLISH = LANGS.filter((lang) => lang !== 'en');

const TTS_LANGUAGE_KEYS = [
  'enUS',
  'esES',
  'frFR',
  'deDE',
  'jaJP',
  'zhCN',
  'ptBR',
];
const PREVIEW_LINE_KEYS = ['mercury', 'venus', 'earth', 'mars', 'jupiter'];

function chrome(lang: string): ChromeStrings {
  return chromeModules[`./locales/${lang}/chrome.json`].default;
}

function ttsLanguages(lang: string): Labels {
  return commonModules[`./locales/${lang}/common.json`].default.cardOptions.tts
    .languages;
}

const GROUPS: Array<{
  name: string;
  labels: (lang: string) => Labels;
  keys: string[];
  translatedInEveryLocale: boolean;
}> = [
  {
    name: 'text colour swatches',
    labels: (lang) => chrome(lang).textColor.swatches,
    keys: TEXT_COLOR_SWATCHES.map((swatch) => swatch.key),
    translatedInEveryLocale: true,
  },
  {
    name: 'text alignment options',
    labels: (lang) => chrome(lang).textAlign.options,
    keys: TEXT_ALIGN_OPTIONS.map((option) => option.key),
    translatedInEveryLocale: true,
  },
  {
    name: 'read-aloud languages',
    labels: ttsLanguages,
    keys: TTS_LANGUAGE_KEYS,
    translatedInEveryLocale: true,
  },
  {
    name: 'overlapping cloze preview lines',
    labels: (lang) => chrome(lang).cloze.lines,
    keys: PREVIEW_LINE_KEYS,
    translatedInEveryLocale: false,
  },
];

describe.each(GROUPS)(
  'Card options $name in every locale',
  ({ labels, keys, translatedInEveryLocale }) => {
    it.each(LANGS)('%s labels exactly the options the form renders', (lang) => {
      expect(Object.keys(labels(lang)).sort()).toEqual([...keys].sort());
    });

    it.each(LANGS)('%s has no empty label', (lang) => {
      for (const value of Object.values(labels(lang))) {
        expect(value.trim().length).toBeGreaterThan(0);
      }
    });

    it.each(NON_ENGLISH)('%s does not copy the English labels', (lang) => {
      const english = labels('en');
      const translated = labels(lang);
      const copied = keys.filter((key) => translated[key] === english[key]);
      if (translatedInEveryLocale) {
        expect(copied).toEqual([]);
      } else {
        expect(copied.length).toBeLessThan(keys.length);
      }
    });
  }
);
