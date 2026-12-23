import os from 'os';
import * as cheerio from 'cheerio';
import { isTag } from 'domhandler';
import { uploadIdentityKey } from '../anki/uploadCardIdentity';
import { guessMarkdownCards } from './guessMarkdownCards';
import { handleNestedBulletPointsInMarkdown } from './handleNestedBulletPointsInMarkdown';
import { parseAnkiAppXml } from './parsers/parseAnkiAppXml';
import CardOption from './Settings';
import CustomExporter from './exporters/CustomExporter';
import { EmbedFileSession } from './exporters/EmbedFileSession';
import Workspace from './WorkSpace';

const STYLED_SPAN = '<span style="color:red">red</span>';

const load = (html: string) => cheerio.load(html, null, false);

const styledElements = (html: string): string[] =>
  load(html)('div, p[style], span, pre')
    .toArray()
    .filter(isTag)
    .map((element) => element.tagName.toLowerCase());

const ankiAppXml = (front: string, back: string) => `<deck name="Deck">
  <fields>
    <text name="Front" sides="10"></text>
    <text name="Back" sides="01"></text>
  </fields>
  <cards>
    <card>
      <field name="Front">${front}</field>
      <field name="Back">${back}</field>
    </card>
  </cards>
</deck>`;

const escapeXml = (text: string) =>
  text.replaceAll('<', '&lt;').replaceAll('>', '&gt;');

describe('styled tags in upload formats that share the markdown renderer', () => {
  beforeAll(() => {
    process.env.WORKSPACE_BASE = os.tmpdir();
  });

  it('keeps a styled span in an AnkiApp field as visible text', () => {
    const deck = parseAnkiAppXml(
      ankiAppXml('Question', escapeXml(STYLED_SPAN))
    );

    const back = deck.notes[0].back;
    expect(styledElements(back)).toEqual([]);
    expect(load(back).root().text().trim()).toBe(STYLED_SPAN);
  });

  it('keeps a styled span in a nested bullet back as visible text', () => {
    const workspace = new Workspace(true, 'fs');
    const decks = handleNestedBulletPointsInMarkdown({
      name: 'notes.md',
      contents: `- Question\n    - ${STYLED_SPAN}`,
      deckName: 'Notes',
      decks: [],
      settings: new CardOption({}),
      exporter: new CustomExporter('notes', workspace.location),
      workspace,
      files: [],
      embedSession: new EmbedFileSession(),
    });

    const back = decks[0].cards[0].back;
    expect(styledElements(back)).toEqual([]);
    expect(load(back).root().text()).toContain(STYLED_SPAN);
  });
});

describe('card-safe tags inside backticks on a markdown front', () => {
  it('render as escaped code, which gives the card a new identity key', () => {
    const result = guessMarkdownCards('## Use `<b>` for bold\n\nIt bolds.\n');
    const front = result?.notes[0].name ?? '';

    expect(front).toContain('<code>&lt;b&gt;</code>');
    expect(uploadIdentityKey({ name: front, back: '' })).not.toBe(
      uploadIdentityKey({ name: 'Use <code><b></code> for bold', back: '' })
    );
  });
});
