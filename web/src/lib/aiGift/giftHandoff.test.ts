import { describe, expect, it } from 'vitest';
import { giftHandoffState, readGiftHandoff } from './giftHandoff';

const notes = new File(['notes'], 'notes.txt');

describe('readGiftHandoff', () => {
  it('reads back the page the file was given on', () => {
    expect(
      readGiftHandoff(
        giftHandoffState({ files: [notes], claude: true, from: 'home' })
      )
    ).toEqual({ files: [notes], claude: true, from: 'home' });
  });

  it('reads a hand-off that names no page', () => {
    expect(
      readGiftHandoff(giftHandoffState({ files: [notes], claude: null }))
    ).toEqual({ files: [notes], claude: null });
  });

  it('drops a page name that is not one of the upload pages', () => {
    expect(
      readGiftHandoff({
        giftHandoff: { files: [notes], claude: null, from: '/somewhere' },
      })
    ).toEqual({ files: [notes], claude: null });
  });
});
