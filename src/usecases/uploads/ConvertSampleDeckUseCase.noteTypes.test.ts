import fs from 'node:fs';
import path from 'node:path';

import { setupTests } from '../../test/configure-jest';
import { shutdownConversionPool } from '../../lib/conversionPool';
import {
  extractApkg,
  parseMediaManifest,
} from '../../services/ApkgPreviewService/extractApkg';
import { parseCollection } from '../../services/ApkgPreviewService/parseCollection';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import {
  SAMPLE_DECK_CARD_COUNT,
  SAMPLE_DECK_CARD_OPTIONS,
} from '../../lib/upload/sampleDeck';
import { ANONYMOUS_CARD_CAP } from '../users/CheckMonthlyCardLimitUseCase';
import {
  buildSampleUpload,
  ConvertSampleDeckUseCase,
} from './ConvertSampleDeckUseCase';
import GeneratePackagesUseCase from './GeneratePackagesUseCase';

const CONVERSION_TIMEOUT_MS = 120_000;

beforeEach(() => setupTests());

afterAll(() => shutdownConversionPool());

interface ShippedNote {
  noteType: string;
  fields: Record<string, string>;
  tags: string[];
  cardOrdinals: number[];
}

async function shippedMedia(apkg: Buffer): Promise<Map<string, Buffer>> {
  const archive = await extractApkg(apkg);
  const media = new Map<string, Buffer>();
  for (const [originalName, archiveName] of parseMediaManifest(
    archive.mediaManifestRaw
  )) {
    const bytes = archive.mediaEntries.get(archiveName);
    if (bytes != null) {
      media.set(originalName, bytes);
    }
  }
  return media;
}

function imageSource(html: string): string {
  const match = /<img src="([^"]+)"/.exec(html);
  if (match == null) {
    throw new Error('no image in the card');
  }
  return match[1];
}

async function shippedNotes(apkg: Buffer): Promise<ShippedNote[]> {
  const archive = await extractApkg(apkg);
  const collection = parseCollection(archive.collectionBuffer, null);
  return [...collection.notes.values()].map((note) => {
    const noteType = collection.noteTypes.get(note.mid);
    const fieldNames = [...(noteType?.fields ?? [])]
      .sort((a, b) => a.ord - b.ord)
      .map((field) => field.name);
    return {
      noteType: noteType?.name ?? '',
      fields: Object.fromEntries(
        fieldNames.map((name, index) => [name, note.fields[index] ?? ''])
      ),
      tags: note.tags.split(' ').filter((tag) => tag.length > 0),
      cardOrdinals: collection.cards
        .filter((card) => card.nid === note.id)
        .map((card) => card.ord)
        .sort((a, b) => a - b),
    };
  });
}

function notesOfType(notes: ShippedNote[], noteType: string): ShippedNote[] {
  return notes.filter((note) => note.noteType === noteType);
}

function withFront(
  notes: ShippedNote[],
  field: string,
  text: string
): ShippedNote {
  const match = notes.find((note) => (note.fields[field] ?? '').includes(text));
  if (match == null) {
    throw new Error(`no note whose ${field} contains "${text}"`);
  }
  return match;
}

interface PlannedNote {
  name: string;
  back: string;
  cloze: boolean;
  mcq: boolean;
  enableInput: boolean;
  answer: string;
  options: string[];
  correctIndices: number[];
  tags: string[];
  media: string[];
}

function plannedNotes(deckInfoPath: string): PlannedNote[] {
  const decks = JSON.parse(fs.readFileSync(deckInfoPath, 'utf8')) as Array<{
    cards: PlannedNote[];
  }>;
  return decks.flatMap((deck) => deck.cards);
}

function plannedWith(notes: PlannedNote[], text: string): PlannedNote {
  const match = notes.find((note) => note.name.includes(text));
  if (match == null) {
    throw new Error(`no planned note whose front contains "${text}"`);
  }
  return match;
}

describe('the sample deck card count', () => {
  it('stays within the signed-out card cap, so a visitor gets every card', () => {
    expect(SAMPLE_DECK_CARD_COUNT).toBeLessThanOrEqual(ANONYMOUS_CARD_CAP);
  });
});

const describeWithPython = process.env.SKIP_CREATE_DECK
  ? describe.skip
  : describe;

const describeWithoutPython = process.env.SKIP_CREATE_DECK
  ? describe
  : describe.skip;

describeWithPython('the sample deck .apkg', () => {
  let notes: ShippedNote[];
  let media: Map<string, Buffer>;
  let cardCount: number;

  beforeAll(async () => {
    setupTests();
    const sample = await new ConvertSampleDeckUseCase().execute();
    cardCount = sample.cardCount;
    notes = await shippedNotes(sample.apkg);
    media = await shippedMedia(sample.apkg);
  }, CONVERSION_TIMEOUT_MS);

  it('reports the card count the deploy smoke expects', () => {
    expect(cardCount).toBe(SAMPLE_DECK_CARD_COUNT);
    expect(notes).toHaveLength(SAMPLE_DECK_CARD_COUNT);
  });

  it('ships a basic card with its answer on the back', () => {
    const basic = withFront(
      notesOfType(notes, 'n2a-basic'),
      'Front',
      'produces most of the cell’s ATP'
    );
    expect(basic.fields.Back).toContain('The mitochondrion.');
    expect(basic.cardOrdinals).toEqual([0]);
  });

  it('tags the card marked with a strikethrough tag and strips the tag from the text', () => {
    const tagged = withFront(
      notesOfType(notes, 'n2a-basic'),
      'Front',
      'building blocks of proteins'
    );
    expect(tagged.tags).toEqual(['biochemistry']);
    expect(tagged.fields.Front).not.toContain('biochemistry');
  });

  it('ships the two-way card in both directions', () => {
    const basics = notesOfType(notes, 'n2a-basic');
    const forward = withFront(basics, 'Front', 'Photosynthesis');
    const backward = withFront(basics, 'Back', 'Photosynthesis');
    expect(forward.fields.Back).toContain('sugar and oxygen');
    expect(backward.fields.Front).toContain('sugar and oxygen');
    expect(forward.fields.Front).not.toContain('🔄');
  });

  it('ships a single cloze as one card numbered c1', () => {
    const cloze = withFront(
      notesOfType(notes, 'n2a-cloze'),
      'Text',
      'build proteins'
    );
    expect(cloze.fields.Text).toContain('{{c1::Ribosomes}}');
    expect(cloze.cardOrdinals).toEqual([0]);
  });

  it('ships two clozes on one note as c1 and c2, one card each', () => {
    const cloze = withFront(
      notesOfType(notes, 'n2a-cloze'),
      'Text',
      'adenine pairs with'
    );
    expect(cloze.fields.Text).toContain('{{c1::thymine}}');
    expect(cloze.fields.Text).toContain('{{c2::cytosine}}');
    expect(cloze.cardOrdinals).toEqual([0, 1]);
  });

  it('ships a typed-answer card with the bold word as the answer to type', () => {
    const [typed] = notesOfType(notes, 'n2a-input');
    expect(typed.fields.Front).toContain('The basic unit of life is the');
    expect(typed.fields.Front).not.toContain('cell');
    expect(typed.fields.Input).toBe('cell');
    expect(typed.fields.Back).toContain('one or more cells');
  });

  it('ships a multiple choice card with the checked option as the answer', () => {
    const [mcq] = notesOfType(notes, 'n2a-mcq');
    expect(mcq.fields.Question).toContain('Where in a plant cell');
    expect(mcq.fields['Multiple Choice']).toBe(
      'Mitochondrion<br>Chloroplast<br>Nucleus<br>Ribosome'
    );
    expect(mcq.fields['Correct Answer']).toBe('Chloroplast');
    expect(mcq.fields.Extra).toContain('chlorophyll');
  });

  it('ships the overlapping cloze list as one c1 card per phase', () => {
    const phases = ['Prophase', 'Metaphase', 'Anaphase', 'Telophase'];
    const overlapping = notesOfType(notes, 'n2a-cloze').filter((note) =>
      note.fields.Text.includes('Prophase')
    );
    expect(overlapping.map((note) => note.fields.Text)).toEqual(
      phases.map((target) =>
        phases
          .map((phase) => (phase === target ? `{{c1::${phase}}}` : phase))
          .join('<br />')
      )
    );
    expect(overlapping.every((note) => note.cardOrdinals.length === 1)).toBe(
      true
    );
  });

  it('ships the image card with the picture bundled as media', () => {
    const image = withFront(
      notesOfType(notes, 'n2a-basic'),
      'Front',
      'shaded purple'
    );
    expect(image.fields.Front).toMatch(/<img src="[0-9a-f]+\.svg"/);
    expect(image.fields.Back).toContain('The nucleus.');
    const bundled = media.get(imageSource(image.fields.Front));
    expect(bundled?.toString('utf8')).toMatch(/^<svg /);
  });
});

describeWithoutPython('the sample deck sent to the deck writer', () => {
  let notes: PlannedNote[];
  let deckDirectory: string;
  let cardCount: number;

  beforeAll(async () => {
    setupTests();
    const workspace = new Workspace(true, 'fs');
    const { packages } = await new GeneratePackagesUseCase().execute(
      false,
      [buildSampleUpload()],
      new CardOption({ ...SAMPLE_DECK_CARD_OPTIONS }),
      workspace
    );
    cardCount = packages.reduce((sum, p) => sum + (p.cardCount ?? 0), 0);
    deckDirectory = workspace.location;
    notes = plannedNotes(path.join(deckDirectory, 'deck_info.json'));
  }, CONVERSION_TIMEOUT_MS);

  it('reports the card count the deploy smoke expects', () => {
    expect(cardCount).toBe(SAMPLE_DECK_CARD_COUNT);
    expect(notes).toHaveLength(SAMPLE_DECK_CARD_COUNT);
  });

  it('plans a basic card, a tagged card and both sides of the two-way card', () => {
    expect(plannedWith(notes, 'cell’s ATP').back).toContain('mitochondrion');
    expect(plannedWith(notes, 'building blocks').tags).toEqual([
      'biochemistry',
    ]);
    expect(
      notes.filter(
        (note) =>
          note.name.includes('Photosynthesis') ||
          note.back.includes('Photosynthesis')
      )
    ).toHaveLength(2);
  });

  it('plans the single and the double cloze with their numbering', () => {
    expect(plannedWith(notes, 'build proteins').name).toContain(
      '{{c1::Ribosomes}}'
    );
    const double = plannedWith(notes, 'adenine pairs with');
    expect(double.name).toContain('{{c1::thymine}}');
    expect(double.name).toContain('{{c2::cytosine}}');
  });

  it('plans the typed-answer card with the bold word as the answer', () => {
    const typed = plannedWith(notes, 'basic unit of life');
    expect(typed).toMatchObject({ enableInput: true, answer: 'cell' });
  });

  it('plans the multiple choice card with the checked option as the answer', () => {
    const mcq = plannedWith(notes, 'Where in a plant cell');
    expect(mcq).toMatchObject({
      mcq: true,
      options: ['Mitochondrion', 'Chloroplast', 'Nucleus', 'Ribosome'],
      correctIndices: [1],
    });
  });

  it('plans one overlapping cloze per phase of mitosis', () => {
    const overlapping = notes.filter((note) => note.name.includes('Prophase'));
    expect(overlapping.map((note) => note.name)).toEqual([
      '{{c1::Prophase}}<br />Metaphase<br />Anaphase<br />Telophase',
      'Prophase<br />{{c1::Metaphase}}<br />Anaphase<br />Telophase',
      'Prophase<br />Metaphase<br />{{c1::Anaphase}}<br />Telophase',
      'Prophase<br />Metaphase<br />Anaphase<br />{{c1::Telophase}}',
    ]);
  });

  it('plans the image card with its picture as media', () => {
    const image = plannedWith(notes, 'shaded purple');
    expect(image.media).toEqual([imageSource(image.name)]);
    expect(
      fs.readFileSync(path.join(deckDirectory, image.media[0]), 'utf8')
    ).toMatch(/^<svg /);
  });
});
