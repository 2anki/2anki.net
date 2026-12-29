import { describe, expect, it } from 'vitest';

import en from '../../lib/i18n/locales/en/tools.json';
import de from '../../lib/i18n/locales/de/tools.json';
import es from '../../lib/i18n/locales/es/tools.json';
import fr from '../../lib/i18n/locales/fr/tools.json';
import it_ from '../../lib/i18n/locales/it/tools.json';
import ja from '../../lib/i18n/locales/ja/tools.json';
import nl from '../../lib/i18n/locales/nl/tools.json';
import pl from '../../lib/i18n/locales/pl/tools.json';
import pt from '../../lib/i18n/locales/pt/tools.json';
import ru from '../../lib/i18n/locales/ru/tools.json';
import zh from '../../lib/i18n/locales/zh/tools.json';

const noticeUnits = [
  ['en', en, 'notes', 'cards'],
  ['de', de, 'Notizen', 'Karten'],
  ['es', es, 'notas', 'tarjetas'],
  ['fr', fr, 'notes', 'cartes'],
  ['it', it_, 'note', 'carte'],
  ['ja', ja, 'ノート', '枚'],
  ['nl', nl, 'notities', 'kaarten'],
  ['pl', pl, 'notatek', 'kart'],
  ['pt', pt, 'notas', 'cartões'],
  ['ru', ru, 'заметок', 'карт'],
  ['zh', zh, '条笔记', '卡片'],
] as const;

describe('import page free plan notice', () => {
  it.each(noticeUnits)(
    '%s counts the import cap in notes, not cards',
    (_locale, tools, noteWord, cardWord) => {
      const notice = tools.import.freePlanNotice;
      expect(notice).toContain(noteWord);
      expect(notice).not.toContain(cardWord);
    }
  );
});
