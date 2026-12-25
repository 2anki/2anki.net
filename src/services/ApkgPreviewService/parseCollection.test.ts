import { buildLegacyCollection } from '../../test/fixtures/apkg/buildLegacyCollection';
import { buildModernCollection } from '../../test/fixtures/apkg/buildModernCollection';
import { InvalidApkgError, UNREADABLE_APKG_MESSAGE } from './extractApkg';
import { NoteLimitExceededError, parseCollection } from './parseCollection';

describe('parseCollection — note limit', () => {
  it('refuses a collection with more notes than the limit, naming the count', () => {
    expect(() => parseCollection(buildLegacyCollection(), 0)).toThrow(
      expect.objectContaining({
        name: 'NoteLimitExceededError',
        noteCount: 1,
        noteLimit: 0,
      })
    );
  });

  it('refuses before reading the note rows', () => {
    const collection = buildLegacyCollection(undefined, { fields: null });

    expect(() => parseCollection(collection, 0)).toThrow(
      NoteLimitExceededError
    );
  });

  it('loads a collection at the limit', () => {
    expect(parseCollection(buildLegacyCollection(), 1).notes.size).toBe(1);
  });

  it('leaves notes whose note type is missing out of the count and the load', () => {
    const collection = buildLegacyCollection(undefined, {
      notesWithoutNoteType: 2,
    });

    expect([...parseCollection(collection, 1).notes.keys()]).toEqual([10]);
  });

  it('keeps notes whose note type is missing when no limit is given', () => {
    const collection = buildLegacyCollection(undefined, {
      notesWithoutNoteType: 2,
    });

    expect(parseCollection(collection).notes.size).toBe(3);
  });
});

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

describe('parseCollection — damaged col row', () => {
  it.each([
    ['note types that are not JSON', { modelsText: '{"1": {"id": 1,' }],
    ['note types that are JSON null', { modelsText: 'null' }],
    ['a deck list that is not JSON', { decksText: '{"2": ' }],
    ['a deck list that is a JSON number', { decksText: '7' }],
    ['a note type that is null', { modelsText: '{"1": null}' }],
    ['a deck that is null', { decksText: '{"2": null}' }],
    ['a note type that is a list', { modelsText: '{"1": []}' }],
    ['a deck that is a list', { decksText: '{"2": [2]}' }],
    [
      'a note type field that is a list',
      { modelsText: '{"1": {"flds": [["Front", 0]]}}' },
    ],
    [
      'note type fields that are not a list',
      { modelsText: '{"1": {"flds": 5}}' },
    ],
    [
      'a note type field that is null',
      { modelsText: '{"1": {"flds": [null]}}' },
    ],
    [
      'note type templates that are not a list',
      { modelsText: '{"1": {"tmpls": "x"}}' },
    ],
    [
      'a note type template that is null',
      { modelsText: '{"1": {"tmpls": [null]}}' },
    ],
  ])('refuses %s as an invalid deck file', (_label, options) => {
    const collection = buildLegacyCollection(undefined, options);

    expect(() => parseCollection(collection)).toThrow(
      new InvalidApkgError(UNREADABLE_APKG_MESSAGE)
    );
    expect(() => parseCollection(collection)).toThrow(InvalidApkgError);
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
