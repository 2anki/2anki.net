import { vi } from 'vitest';
import fs from 'node:fs';
import { zipSync } from 'fflate';

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

import { PrepareDeck } from './PrepareDeck';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { DAMAGED_ZIP_MESSAGE } from '../../../lib/zip/damagedZipMessage';
import {
  ZipDecompressedTooLargeError,
  ZipTooManyEntriesError,
} from '../../../lib/zip/zipTooLargeErrors';
import { setupTests } from '../../../test/configure-jest';
import {
  handBuiltZip,
  workbookOfCards,
  workbookWithDataDescriptors,
  workbookWithEmptyParts,
  workbookWithParts,
  withDirectoryEntryRepeated,
} from '../../../test/fakes/workbookArchives';
import { zipWithUndecodableEntries } from '../../../test/fakes/zipsUnderstatingTheirSize';

const MB = 1024 * 1024;
const BOMB_PART = 'xl/media/image1.bin';

describe('PrepareDeck: a spreadsheet whose archive expands past the limits', () => {
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;
  let workspace: Workspace;

  beforeAll(() => {
    process.env.SKIP_CREATE_DECK = 'true';
  });

  afterAll(() => {
    if (skipCreateDeck == null) {
      delete process.env.SKIP_CREATE_DECK;
    } else {
      process.env.SKIP_CREATE_DECK = skipCreateDeck;
    }
  });

  beforeEach(() => {
    setupTests();
    workspace = new Workspace(true, 'fs');
  });

  afterEach(() => {
    fs.rmSync(workspace.location, { recursive: true, force: true });
  });

  function prepare(contents: Buffer) {
    return PrepareDeck({
      name: 'cards.xlsx',
      files: [{ name: 'cards.xlsx', contents }],
      settings: new CardOption({ ...CardOption.LoadDefaultOptions() }),
      noLimits: true,
      workspace,
    });
  }

  it('refuses a directory that lists one compressed part over and over', async () => {
    const zeros = workbookWithParts(3, {
      [BOMB_PART]: new Uint8Array(8 * MB),
    });
    const bomb = withDirectoryEntryRepeated(zeros, BOMB_PART, 70);

    expect(bomb.length).toBeLessThan(MB);
    await expect(prepare(bomb)).rejects.toMatchObject({
      name: 'IncompleteZipError',
      message: DAMAGED_ZIP_MESSAGE,
    });
  });

  it('refuses a part declaring more than the budget before inflating it', async () => {
    const bomb = handBuiltZip([
      { name: BOMB_PART, content: Buffer.from('x'), declaredSize: 600 * MB },
    ]);

    await expect(prepare(bomb)).rejects.toBeInstanceOf(
      ZipDecompressedTooLargeError
    );
  });

  it('refuses a workbook holding more parts than any spreadsheet has', async () => {
    await expect(
      prepare(workbookWithEmptyParts(3, 10_001))
    ).rejects.toBeInstanceOf(ZipTooManyEntriesError);
  });

  it('refuses a part whose compressed data does not decode, without hanging', async () => {
    const damaged = zipWithUndecodableEntries(workbookWithParts(3, {}), [
      'xl/worksheets/sheet1.xml',
    ]);

    await expect(prepare(damaged)).rejects.toMatchObject({
      name: 'IncompleteZipError',
      message: DAMAGED_ZIP_MESSAGE,
    });
  }, 10_000);

  it('refuses a bomb nested as the Index.zip SheetJS opens as a second workbook', async () => {
    const zeros = workbookWithParts(3, {
      [BOMB_PART]: new Uint8Array(8 * MB),
    });
    const inner = withDirectoryEntryRepeated(zeros, BOMB_PART, 70);
    const outer = Buffer.from(zipSync({ 'Index.zip': new Uint8Array(inner) }));

    await expect(prepare(outer)).rejects.toMatchObject({
      name: 'IncompleteZipError',
      message: DAMAGED_ZIP_MESSAGE,
    });
  });

  it('converts a workbook with a picture as before', async () => {
    const withPicture = workbookWithParts(3, {
      [BOMB_PART]: new Uint8Array(2 * MB),
    });

    const plain = await prepare(workbookOfCards(3));
    const pictured = await prepare(withPicture);

    expect(pictured?.cardCount).toBe(3);
    expect(pictured?.cardCount).toBe(plain?.cardCount);
  });

  it('converts a workbook whose sizes follow the data, as LibreOffice writes it', async () => {
    const plain = await prepare(workbookOfCards(3));
    const streamed = await prepare(workbookWithDataDescriptors(3));

    expect(streamed?.cardCount).toBe(3);
    expect(streamed?.cardCount).toBe(plain?.cardCount);
  });
});
