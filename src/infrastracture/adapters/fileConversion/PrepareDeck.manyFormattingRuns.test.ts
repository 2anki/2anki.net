import { vi } from 'vitest';
import fs from 'node:fs';

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

import { PrepareDeck } from './PrepareDeck';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { setupTests } from '../../../test/configure-jest';
import {
  buildDocx,
  docxParagraph,
  docxRun,
} from '../../../test/fakes/buildDocx';
import { WordLayoutChoiceError } from '../../../lib/upload/wordLayoutChoice';

const RUN_PAIRS = 40_000;

function italicRun(text: string): string {
  return `<w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
}

function manyRunsDocx(): Buffer {
  const runs = Array.from(
    { length: RUN_PAIRS },
    (_unused, index) =>
      docxRun(`b${index}`, { bold: true }) + italicRun(`i${index}`)
  ).join('');
  return buildDocx({
    body:
      docxParagraph(docxRun('Term - ') + runs) +
      docxParagraph(docxRun('Frontal bone')),
  });
}

describe('PrepareDeck: a Word paragraph of 40 000 formatting run pairs', () => {
  const workspaces: Workspace[] = [];
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;
  let contents: Buffer;

  beforeAll(() => {
    process.env.SKIP_CREATE_DECK = 'true';
    contents = manyRunsDocx();
  });

  afterAll(() => {
    if (skipCreateDeck == null) {
      delete process.env.SKIP_CREATE_DECK;
    } else {
      process.env.SKIP_CREATE_DECK = skipCreateDeck;
    }
  });

  beforeEach(() => setupTests());

  afterEach(() => {
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  function convert(options: Record<string, string>) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    return PrepareDeck({
      name: 'notes.docx',
      files: [{ name: 'notes.docx', contents }],
      settings: new CardOption({
        ...CardOption.LoadDefaultOptions(),
        ...options,
      }),
      noLimits: true,
      workspace,
    });
  }

  it('converts in linear time without the layout question', async () => {
    const result = await convert({});
    expect(result?.cardCount).toBe(2);
  }, 30_000);

  it('asks how it is written in linear time', async () => {
    const asked = await convert({ 'ask-word-layout': 'true' }).then(
      () => null,
      (error: unknown) => error
    );
    expect(asked).toBeInstanceOf(WordLayoutChoiceError);
  }, 45_000);
});
