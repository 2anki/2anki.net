import os from 'os';
import * as cheerio from 'cheerio';
import { isTag } from 'domhandler';
import {
  uploadIdentityFingerprint,
  uploadIdentityKey,
} from '../anki/uploadCardIdentity';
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

describe('an image with a query string on a Q:/A: back', () => {
  const card = () =>
    guessMarkdownCards(
      'Q: What is shown?\nA: <img src="https://host/i.png?a=1&b=2">\n'
    )?.notes[0];
  const mainEraBack = '<p><img src="https://host/i.png?a=1&b=2"></p>\n';

  it('writes the ampersand in src as an entity', () => {
    expect(card()?.back).toBe(
      '<p><img src="https://host/i.png?a=1&amp;b=2"></p>\n'
    );
  });

  it('keeps the upload fingerprint main gave it, so a re-upload is no edit', () => {
    const note = card();

    expect(
      uploadIdentityFingerprint({ name: note?.name ?? '', back: note?.back })
    ).toBe(
      uploadIdentityFingerprint({
        name: '<p>What is shown?</p>\n',
        back: mainEraBack,
      })
    );
  });
});

describe('a markdown front with more typed openers than the limit', () => {
  const rubyWord = '<ruby>漢<rt>かん</rt></ruby>';
  const words = 300;
  const front = () =>
    guessMarkdownCards(`## ${rubyWord.repeat(words)}\n\nAnswer\n`)?.notes[0]
      .name ?? '';
  const mainEraFront = `<p>${rubyWord.repeat(words)}</p>\n`;

  it('keeps the words past the limit as text on the front', () => {
    expect(front()).toBe(
      `<p>${rubyWord.repeat(256)}${'&lt;ruby&gt;漢&lt;rt&gt;かん&lt;/rt&gt;&lt;/ruby&gt;'.repeat(words - 256)}</p>\n`
    );
  });

  it('gets a new identity key, so its first re-upload adds a new card', () => {
    expect(uploadIdentityKey({ name: front(), back: '' })).not.toBe(
      uploadIdentityKey({ name: mainEraFront, back: '' })
    );
  });
});

describe('a Q:/A: back with more typed openers than the limit', () => {
  const rubyWord = '<ruby>漢<rt>かん</rt></ruby>';
  const words = 300;
  const note = () =>
    guessMarkdownCards(`Q: Read it\nA: ${rubyWord.repeat(words)}\n`)?.notes[0];
  const mainEraBack = `<p>${rubyWord.repeat(words)}</p>\n`;

  it('gets a new fingerprint, so its first re-upload updates the note', () => {
    const rendered = note();

    expect(rendered?.back).toContain('&lt;ruby&gt;');
    expect(
      uploadIdentityFingerprint({
        name: rendered?.name ?? '',
        back: rendered?.back,
      })
    ).not.toBe(
      uploadIdentityFingerprint({
        name: rendered?.name ?? '',
        back: mainEraBack,
      })
    );
  });
});

describe('a markdown front with more stray closers than the limit', () => {
  const closers = 600;
  const front = () =>
    guessMarkdownCards(`## ${'x</b>'.repeat(closers)}\n\nAnswer\n`)?.notes[0]
      .name ?? '';
  const mainEraFront = `<p>${'x</b>'.repeat(closers)}</p>\n`;

  it('keeps the closers past the limit as text', () => {
    expect(front()).toContain('x&lt;/b&gt;');
  });

  it('gets a new identity key, so its first re-upload adds a new card', () => {
    expect(uploadIdentityKey({ name: front(), back: '' })).not.toBe(
      uploadIdentityKey({ name: mainEraFront, back: '' })
    );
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
