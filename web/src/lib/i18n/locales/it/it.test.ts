import { describe, expect, it } from 'vitest';

import enAccount from '../en/account.json';
import enAnkify from '../en/ankify.json';
import enChat from '../en/chat.json';
import enCommon from '../en/common.json';
import enErrors from '../en/errors.json';
import enLanding from '../en/landing.json';
import enMarketing from '../en/marketing.json';
import enSearch from '../en/search.json';
import enTools from '../en/tools.json';
import itAccount from './account.json';
import itAnkify from './ankify.json';
import itChat from './chat.json';
import itCommon from './common.json';
import itErrors from './errors.json';
import itLanding from './landing.json';
import itMarketing from './marketing.json';
import itSearch from './search.json';
import itTools from './tools.json';

type Json = Record<string, unknown>;

const namespaces: Record<string, { en: Json; it: Json }> = {
  account: { en: enAccount, it: itAccount },
  ankify: { en: enAnkify, it: itAnkify },
  chat: { en: enChat, it: itChat },
  common: { en: enCommon, it: itCommon },
  errors: { en: enErrors, it: itErrors },
  landing: { en: enLanding, it: itLanding },
  marketing: { en: enMarketing, it: itMarketing },
  search: { en: enSearch, it: itSearch },
  tools: { en: enTools, it: itTools },
};

function flatten(value: Json, prefix = '', out: Record<string, string> = {}) {
  for (const [key, raw] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (raw && typeof raw === 'object') {
      flatten(raw as Json, path, out);
    } else {
      out[path] = String(raw);
    }
  }
  return out;
}

function placeholders(text: string): string[] {
  return (text.match(/\{\{\s*[^}]+\s*\}\}/g) ?? []).sort();
}

const allowedIdentical = new Set<string>([
  'tools:mindmaps.keyBackspace',
  'tools:mindmaps.keyTab',
  'tools:mindmaps.keyEscape',
  'tools:mindmaps.keyCtrlCmd',
  'account:subscription.premium',
  'account:planDetails.free',
  'ankify:subscriptions.inAnki',
  'ankify:workspace.backLink',
  'ankify:stats.months.feb',
  'ankify:stats.months.mar',
  'ankify:stats.months.apr',
  'ankify:stats.months.nov',
  'ankify:page.reviewTrackerFallback',
  'common:nav.chat',
  'common:nav.autoSync',
  'common:nav.account',
  'common:nav.privacy',
  'common:account.title',
  'common:language.english',
  'common:language.german',
  'common:auth.common.email',
  'common:auth.common.password',
  'common:pricing.features.notionToAnkiTitle',
  'common:pricing.features.ankiToNotionTitle',
  'common:downloads.source.notion',
  'common:downloads.source.dropbox',
  'common:downloads.source.drive',
  'common:modals.producer.team2to10',
  'common:modals.producer.team11to50',
  'common:cardOptions.groups.media',
  'landing:limits.sizeFree',
  'common:cardOptions.mcq.off',
  'common:cardOptions.mcq.on',
  'common:cardOptions.mcq.introSuffix',
  'common:cardOptions.mcq.extra',
  'common:cardOptions.overlappingCloze.off',
  'common:cardOptions.cardStyle.cloze',
  'common:cardOptions.audio.heading',
  'common:cardOptions.templates.introSuffix',
  'common:upload.form.apkgRejectSecondarySuffix',
  'common:upload.form.fileCount_one',
  'marketing:about.philosophySuffix',
  'marketing:status.api',
  'marketing:status.database',
  'marketing:contact.errorSuffix',
  'marketing:contact.emailLabel',
  'marketing:footer.tokushoho',
  'search:page.titleConnected',
  'search:results.scopeWorkspace',
  'search:results.emptyBodySuffix',
  'tools:occlusion.noPagesMatchPost',
  'tools:rules.labelToggle',
  'landing:pages.anki-for-japanese.example.front',
  'landing:pages.markdown-to-anki.example.back',
  'landing:pages.step1-anki.example.back',
  'landing:pages.convert-pdf-to-anki.example.back',
  'landing:pages.convert-csv-to-anki.example.front',
  'landing:pages.convert-notion-toggles-to-anki.example.back',
  'landing:pages.convert-notion-export-to-anki.example.back',
  'landing:pages.convert-lingvist-to-anki.example.front',
  'landing:pages.convert-lingvist-to-anki.example.back',
  'landing:pages.convert-studystack-to-anki.example.back',
  'landing:pages.convert-pleco-to-anki.example.deck',
  'landing:pages.convert-pleco-to-anki.example.front',
  'landing:pages.convert-language-reactor-to-anki.example.front',
  'landing:pages.convert-kindle-to-anki.example.extra',
  'landing:pages.convert-notion-export-to-anki.formats.1',
  'landing:pages.convert-photo-to-anki.formats.0',
  'landing:pages.convert-photo-to-anki.formats.1',
  'landing:pages.convert-photo-to-anki.formats.2',
  'landing:pages.convert-photo-to-anki.formats.3',
  'landing:pages.convert-photo-to-anki.formats.4',
  'landing:pages.convert-screenshot-to-anki.formats.0',
  'landing:pages.convert-screenshot-to-anki.formats.1',
  'landing:pages.convert-screenshot-to-anki.formats.2',
  'landing:pages.convert-screenshot-to-anki.formats.3',
  'landing:pages.convert-screenshot-to-anki.formats.4',
  'landing:pages.powerpoint-to-anki.formats.0',
  'landing:pages.powerpoint-to-anki.formats.1',
  'landing:pages.powerpoint-to-anki.formats.2',
  'landing:pages.powerpoint-to-anki.formats.3',
  'landing:pages.powerpoint-to-anki.formats.4',
  'landing:pages.powerpoint-to-anki.formats.5',
  'landing:pages.powerpoint-to-anki.formats.6',
  'landing:pages.powerpoint-to-anki.formats.7',
  'landing:hero.upsellSeparator',
]);

const ankiNoteTypeName = /^pages\.[^.]+\.example\.noteType$/;

describe('Italian locale', () => {
  for (const [name, { en, it: itLocale }] of Object.entries(namespaces)) {
    const enFlat = flatten(en);
    const itFlat = flatten(itLocale);

    it(`${name}: has the same keys as English`, () => {
      expect(Object.keys(itFlat).sort()).toEqual(Object.keys(enFlat).sort());
    });

    it(`${name}: preserves interpolation placeholders`, () => {
      for (const key of Object.keys(enFlat)) {
        expect(placeholders(itFlat[key])).toEqual(placeholders(enFlat[key]));
      }
    });

    it(`${name}: translates every value except protected strings`, () => {
      const untranslated = Object.keys(enFlat).filter(
        (key) =>
          enFlat[key] === itFlat[key] &&
          !allowedIdentical.has(`${name}:${key}`) &&
          !(name === 'landing' && ankiNoteTypeName.test(key))
      );
      expect(untranslated).toEqual([]);
    });
  }
});
