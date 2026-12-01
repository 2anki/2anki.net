import { buildLegacyCollection } from '../../test/fixtures/apkg/buildLegacyCollection';
import { buildModernCollection } from '../../test/fixtures/apkg/buildModernCollection';
import { InvalidApkgError } from './extractApkg';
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
});

describe('parseCollection — malformed legacy note types and decks', () => {
  it.each([
    ['fields that are not a list', { '1': { id: 1, flds: 'Front' } }],
    ['templates that are not a list', { '1': { id: 1, tmpls: {} } }],
    ['a field that is null', { '1': { id: 1, flds: [null] } }],
    ['a note type that is null', { '1': null }],
  ])('refuses %s as an unreadable deck', (_case, models) => {
    expect(() => parseCollection(buildLegacyCollection(models))).toThrow(
      InvalidApkgError
    );
  });

  it.each([
    ['note types that are not JSON', { rawModels: '{not json' }],
    ['note types that are null', { rawModels: 'null' }],
    ['decks that are not JSON', { rawDecks: '{not json' }],
  ])('refuses %s as an unreadable deck', (_case, options) => {
    const collection = buildLegacyCollection(undefined, options);

    expect(() => parseCollection(collection)).toThrow(InvalidApkgError);
  });

  it('reads null field and template lists as empty', () => {
    const result = parseCollection(
      buildLegacyCollection({ '1': { id: 1, flds: null, tmpls: null } })
    );

    expect(result.noteTypes.get(1)).toMatchObject({
      fields: [],
      templates: [],
    });
  });

  it('still reads a collection whose note type entry is a plain string', () => {
    const result = parseCollection(buildLegacyCollection({ '1': 'Basic' }));

    expect(result.notes.size).toBe(1);
  });

  it('reads note types listed as a JSON array', () => {
    const result = parseCollection(
      buildLegacyCollection(undefined, {
        rawModels: JSON.stringify([{ id: 1, name: 'Basic' }]),
      })
    );

    expect(result.noteTypes.get(1)?.name).toBe('Basic');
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
