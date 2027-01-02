import fs from 'fs';
import os from 'os';
import path from 'path';
import { strToU8, zipSync } from 'fflate';

import { ZipHandler } from './zip';
import { ZipPhotoReadAllowance } from './zipPhotoReadAllowance';
import CardOption from '../parser/Settings';
import { DeckParser } from '../parser/DeckParser';
import Workspace from '../parser/WorkSpace';
import { setupTests } from '../../test/configure-jest';

beforeEach(() => setupTests());

const stripTags = (html: string) => html.replace(/<[^>]*>/g, '').trim();

describe('an image quiz photo left unread by the per-zip cap', () => {
  it('becomes a card with only the image on the front and an empty back', async () => {
    const noReadsLeftInThisZip = new ZipPhotoReadAllowance(
      { userId: null, anonymousPassId: null },
      async () => {
        throw new Error('the per-zip cap refuses before reserving');
      },
      { perZip: 0, perMonth: 10 }
    );
    const settings = new CardOption({ 'image-quiz-html-to-anki': 'true' });
    const handler = new ZipHandler(
      { anonymous: true },
      noReadsLeftInThisZip,
      10
    );
    await handler.build(
      zipSync({ 'photo.png': strToU8('png bytes') }),
      true,
      settings,
      fs.mkdtempSync(path.join(os.tmpdir(), 'zip-unread-photo-'))
    );
    const quizPage = handler.files.find((file) => file.name.endsWith('.html'));
    if (quizPage == null) throw new Error('no image quiz page was built');

    const workspace = new Workspace(true, 'fs');
    const parser = new DeckParser({
      name: quizPage.name,
      settings,
      files: handler.files,
      noLimits: true,
      workspace,
    });
    await parser.writeDeckInfo(workspace);

    const cards = parser.payload.flatMap((deck) => deck.cards);
    expect(cards).toHaveLength(1);
    expect(cards[0].name).toMatch(/<img src="[0-9a-f]+\.png">/);
    expect(stripTags(cards[0].name)).toBe('');
    expect(stripTags(cards[0].back)).toBe('');
  });
});
