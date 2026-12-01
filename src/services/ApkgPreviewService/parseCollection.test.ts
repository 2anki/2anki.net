import { buildLegacyCollection } from '../../test/fixtures/apkg/buildLegacyCollection';
import { buildModernCollection } from '../../test/fixtures/apkg/buildModernCollection';
import { parseCollection } from './parseCollection';

describe('parseCollection — legacy schema', () => {
  it('loads note types, notes, and cards from a legacy col row', () => {
    const result = parseCollection(buildLegacyCollection());

    expect(result.noteTypes.size).toBe(1);
    const noteType = result.noteTypes.get(1);
    expect(noteType?.name).toBe('Basic');
    expect(noteType?.fields.map((f) => f.name)).toEqual(['Front', 'Back']);
    expect(noteType?.templates[0]?.qfmt).toBe('{{Front}}');
    expect(noteType?.css).toContain('.card');

    expect(result.notes.size).toBe(1);
    expect(result.notes.get(10)?.fields).toEqual(['hello', 'world']);

    expect(result.decks.get(2)?.name).toBe('Demo');

    expect(result.cards).toHaveLength(1);
    expect(result.cards[0]).toMatchObject({ id: 100, nid: 10, did: 2, ord: 0 });
  });

  it('loads a note type that lists no name, fields or templates', () => {
    const result = parseCollection(
      buildLegacyCollection({ '1': { id: 1, type: 0 } })
    );

    expect(result.noteTypes.get(1)).toEqual({
      id: 1,
      name: '',
      type: 0,
      css: '',
      fields: [],
      templates: [],
    });
    expect(result.notes.get(10)?.fields).toEqual(['hello', 'world']);
  });
});

describe('parseCollection — modern schema (collection.anki21b)', () => {
  function modernFixture(kind: 0 | 1) {
    return buildModernCollection({
      noteType: {
        id: 1,
        name: kind === 1 ? 'Cloze' : 'Basic',
        kind,
        css: '.card { color: black; }',
        fields: ['Text', 'Extra'],
        templates: [{ name: 'Card 1', qfmt: '{{Text}}', afmt: '{{Extra}}' }],
      },
      deck: { id: 2, name: 'Demo' },
      note: { id: 10, fields: ['front', 'back'] },
      cards: [{ id: 100, ord: 0 }],
    });
  }

  it('reads the cloze kind from the notetype config blob', () => {
    const result = parseCollection(modernFixture(1));

    expect(result.noteTypes.get(1)?.type).toBe(1);
  });

  it('treats a config blob without a kind field as a normal note type', () => {
    const result = parseCollection(modernFixture(0));

    expect(result.noteTypes.get(1)?.type).toBe(0);
  });

  it('still reads css and templates from the config blobs', () => {
    const noteType = parseCollection(modernFixture(1)).noteTypes.get(1);

    expect(noteType?.css).toBe('.card { color: black; }');
    expect(noteType?.templates[0]).toMatchObject({
      qfmt: '{{Text}}',
      afmt: '{{Extra}}',
    });
  });
});
