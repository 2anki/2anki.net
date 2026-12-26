import * as cheerio from 'cheerio';

import ApkgPreviewService from './ApkgPreviewService';
import { resetPreviewMemoryLimitsForTesting } from './previewMemoryLimits';
import { NormalizedCollection } from './types';

beforeEach(() => {
  resetPreviewMemoryLimitsForTesting();
});

function makeMcqCollection(question: string): NormalizedCollection {
  const noteType = {
    id: 1,
    name: 'n2a-mcq',
    type: 0 as const,
    css: '',
    fields: [
      { name: 'Question', ord: 0 },
      { name: 'Multiple Choice', ord: 1 },
      { name: 'Correct Answer', ord: 2 },
      { name: 'Extra', ord: 3 },
    ],
    templates: [
      {
        name: 'n2a-mcq',
        ord: 0,
        qfmt: '<div class="front">{{Question}}</div>',
        afmt: '<div class="back">{{Question}}</div>',
      },
    ],
  };
  const note = {
    id: 10,
    mid: 1,
    tags: '',
    fields: [question, 'Zurich<br>Bern', 'Bern', ''],
  };
  return {
    noteTypes: new Map([[1, noteType]]),
    notes: new Map([[10, note]]),
    decks: new Map([[2, { id: 2, name: 'Switzerland' }]]),
    cards: [{ id: 100, nid: 10, did: 2, ord: 0 }],
  };
}

function frontOf(question: string) {
  const service = new ApkgPreviewService();
  const parsed = {
    collection: makeMcqCollection(question),
    mediaMap: new Map<string, string>(),
    mediaEntries: new Map<string, Buffer>(),
    parsedAt: Date.now(),
  };
  const [card] = service.getCardsPage(parsed, 0, 10, '').cards;
  return cheerio.load(card.front, null, false);
}

describe('ApkgPreviewService — MCQ fields with commented styles', () => {
  it('keeps a commented style in the question without its comment', () => {
    const front = frontOf(
      '<span class="q" style="color: navy /* brand */">Capital?</span>'
    );

    expect(front('.q').attr('style')).toBe('color:navy');
  });

  it('drops a comment-split expression in the question', () => {
    const front = frontOf(
      '<span class="q" style="width: expr/**/ession(x)">Capital?</span>'
    );

    expect(front('.q').attr('style')).toBeUndefined();
  });
});
