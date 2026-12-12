import { setupTests } from '../../test/configure-jest';
import { extractApkg } from '../../services/ApkgPreviewService/extractApkg';
import { parseCollection } from '../../services/ApkgPreviewService/parseCollection';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';
import { TABLE_IMAGE } from '../../test/uploadGuidBaseline';

const CONVERSION_TIMEOUT_MS = 120_000;

beforeEach(() => setupTests());

function htmlPage(summary: string, back: string): string {
  return `<html><head><title>Cells</title></head><body><article class="page sans"><header><h1 class="page-title">Cells</h1></header><div class="page-body"><ul class="toggle"><li><details open=""><summary>${summary}</summary>${back}</details></li></ul></div></article></body></html>`;
}

const MIXED_TITLE = '<code>Ribosomes</code> build <strong>proteins</strong>';

const uploads = [
  {
    kind: 'HTML',
    name: 'cells.html',
    contents: htmlPage(MIXED_TITLE, '<p>From amino acids.</p>'),
  },
  {
    kind: 'markdown',
    name: 'cells.md',
    contents: '## `Ribosomes` build **proteins**\n\nFrom amino acids.\n',
  },
];

function parserFor(
  upload: { name: string; contents: string },
  options: Record<string, string>
) {
  const workspace = new Workspace(true, 'fs');
  const parser = new DeckParser({
    name: upload.name,
    settings: new CardOption({ cherry: 'false', ...options }),
    files: [{ name: upload.name, contents: upload.contents }],
    noLimits: true,
    workspace,
  });
  return { parser, workspace };
}

async function plannedCard(
  upload: { name: string; contents: string },
  options: Record<string, string>
) {
  const { parser, workspace } = parserFor(upload, options);
  await parser.writeDeckInfo(workspace);
  return parser.payload[0].cards[0];
}

describe('an uploaded toggle title with both code and bold text', () => {
  it.each(uploads)(
    'ships a cloze card with no typed-answer marker in a $kind upload',
    async (upload) => {
      const card = await plannedCard(upload, { 'enable-input': 'true' });

      expect(card.cloze).toBe(true);
      expect(card.name).toContain('{{c1::Ribosomes}}');
      expect(card.name).toContain('proteins');
      expect(card.name).not.toContain('{{type:');
      expect(card.enableInput).toBe(false);
      expect(card.answer).toBe('');
    }
  );

  it.each(uploads)(
    'keeps the typed answer in a $kind upload once Cloze Deletion is off',
    async (upload) => {
      const card = await plannedCard(upload, {
        'enable-input': 'true',
        cloze: 'false',
      });

      expect(card).toMatchObject({
        cloze: false,
        enableInput: true,
        answer: 'proteins',
      });
      expect(card.name).toContain('{{type:Input}}');
    }
  );

  it.each([
    ['grouped per toggle', { 'group-cloze-per-toggle': 'true' }],
    ['with Multiple choice on', { 'mcq-enabled': 'true' }],
  ])('ships the cloze card %s', async (_label, extra) => {
    const card = await plannedCard(uploads[0], {
      'enable-input': 'true',
      ...extra,
    });

    expect(card.cloze).toBe(true);
    expect(card.name).toContain('Ribosomes}}');
    expect(card.name).not.toContain('{{type:');
    expect(card.enableInput).toBe(false);
  });

  it('ships a cloze card when the code holds braces', async () => {
    const card = await plannedCard(
      {
        name: 'cells.html',
        contents: htmlPage(
          '<code>f{x}</code> is the <strong>image</strong> of x',
          ''
        ),
      },
      { 'enable-input': 'true' }
    );

    expect(card.cloze).toBe(true);
    expect(card.name).toContain('{{c1::');
    expect(card.name).not.toContain('{{type:');
    expect(card.enableInput).toBe(false);
  });

  it('ships a cloze card when the code and bold text sit in the content and the content makes the cloze', async () => {
    const card = await plannedCard(
      {
        name: 'cells.html',
        contents: htmlPage(
          'Protein synthesis',
          '<p><code>Ribosomes</code> build <strong>proteins</strong></p>'
        ),
      },
      { 'enable-input': 'true', 'cloze-from-toggle-content': 'true' }
    );

    expect(card.cloze).toBe(true);
    expect(card.name).toContain('{{c1::Ribosomes}}');
    expect(card.name).not.toContain('{{type:');
    expect(card.enableInput).toBe(false);
    expect(card.back).toContain('Protein synthesis');
  });

  it('keeps the typed-answer card when the bold wraps the only code, since no cloze is left to win', async () => {
    const card = await plannedCard(
      {
        name: 'cells.html',
        contents: htmlPage('<strong><code>x</code></strong> is great', ''),
      },
      { 'enable-input': 'true' }
    );

    expect(card).toMatchObject({ enableInput: true, answer: '{{c1::x}}' });
    expect(card.name).toContain('{{type:Input}}');
    expect(card.name).not.toContain('{{c');
    expect(card.guidFront).toBeUndefined();
  });

  it('turns a tag struck inside the bold into a tag on the fixed card', async () => {
    const card = await plannedCard(
      {
        name: 'cells.html',
        contents: htmlPage(
          '<code>x</code> and <strong>word <del>#inbold</del></strong>',
          '<p>b</p>'
        ),
      },
      { 'enable-input': 'true' }
    );

    expect(card.name).toContain('<strong>word </strong>');
    expect(card.name).not.toContain('{{type:');
    expect(card.tags).toContain('#inbold');
    expect(card.guidFront).toContain('{{type:Input}}');
  });

  it('embeds an image inside the bold on the fixed card', async () => {
    const workspace = new Workspace(true, 'fs');
    const parser = new DeckParser({
      name: 'cells.html',
      settings: new CardOption({ cherry: 'false', 'enable-input': 'true' }),
      files: [
        {
          name: 'cells.html',
          contents: htmlPage(
            '<code>x</code> and <strong>word <img src="pic.png"></strong>',
            '<p>b</p>'
          ),
        },
        TABLE_IMAGE,
      ],
      noLimits: true,
      workspace,
    });
    await parser.writeDeckInfo(workspace);
    const card = parser.payload[0].cards[0];

    expect(card.media).toHaveLength(1);
    expect(card.name).toContain(
      `<strong>word <img src="${card.media[0]}"></strong>`
    );
    expect(card.name).not.toContain('{{type:');
  });

  it('still types the bold word when the title has no code, with Cloze Deletion on', async () => {
    const card = await plannedCard(
      {
        name: 'cells.html',
        contents: htmlPage(
          'The basic unit of life is the <strong>cell</strong>',
          ''
        ),
      },
      { 'enable-input': 'true' }
    );

    expect(card).toMatchObject({ enableInput: true, answer: 'cell' });
    expect(card.name).not.toContain('{{c');
  });
});

interface ShippedNote {
  noteType: string;
  fields: Record<string, string>;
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
    };
  });
}

const describeWithPython = process.env.SKIP_CREATE_DECK
  ? describe.skip
  : describe;

describeWithPython('the .apkg built from that upload', () => {
  it.each(uploads)(
    'holds one cloze note whose fields carry no typed-answer marker in a $kind upload',
    async (upload) => {
      const { parser, workspace } = parserFor(upload, {
        'enable-input': 'true',
      });
      const notes = await shippedNotes(await parser.build(workspace));

      expect(notes).toHaveLength(1);
      expect(notes[0].noteType).toBe('n2a-cloze');
      expect(notes[0].fields.Text).toContain('{{c1::Ribosomes}}');
      expect(notes[0].fields.Text).toContain('proteins');
      for (const value of Object.values(notes[0].fields)) {
        expect(value).not.toContain('{{type:');
      }
    },
    CONVERSION_TIMEOUT_MS
  );
});
