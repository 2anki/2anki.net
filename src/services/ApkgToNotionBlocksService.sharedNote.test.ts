import ApkgToNotionBlocksService from './ApkgToNotionBlocksService';
import { NormalizedCollection, NoteType } from './ApkgPreviewService/types';

const basicAndReversed: NoteType = {
  id: 1,
  name: 'Basic (and reversed card)',
  type: 0,
  css: '',
  fields: [
    { name: 'Front', ord: 0 },
    { name: 'Back', ord: 1 },
  ],
  templates: [
    { name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{Back}}' },
    { name: 'Card 2', ord: 1, qfmt: '{{Back}}', afmt: '{{Front}}' },
  ],
};

function reversedNoteCollection(): NormalizedCollection {
  return {
    noteTypes: new Map([[1, basicAndReversed]]),
    notes: new Map([
      [
        100,
        { id: 100, mid: 1, tags: '', fields: ['Capital of France', 'Paris'] },
      ],
    ]),
    decks: new Map([[10, { id: 10, name: 'Geography' }]]),
    cards: [
      { id: 1000, nid: 100, did: 10, ord: 0 },
      { id: 1001, nid: 100, did: 10, ord: 1 },
    ],
  };
}

describe('ApkgToNotionBlocksService with forward and reverse cards from one note', () => {
  const result = new ApkgToNotionBlocksService().transform(
    reversedNoteCollection(),
    new Map(),
    10000
  );

  it('writes one toggle heading for the note', () => {
    const toggles = result.deckPages[0].children.filter(
      (block) => block.type === 'heading_3'
    );
    expect(toggles).toHaveLength(1);
    const [toggle] = toggles;
    if (toggle.type !== 'heading_3') throw new Error('expected heading_3');
    expect(toggle.heading_3.rich_text[0].plain_text).toBe('Capital of France');
  });

  it('counts one note toward the import total', () => {
    expect(result.totalNotes).toBe(1);
    expect(result.importedNotes).toBe(1);
  });
});
