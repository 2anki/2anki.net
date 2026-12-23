import os from 'os';
import * as cheerio from 'cheerio';
import ApkgPreviewService from '../ApkgPreviewService/ApkgPreviewService';
import { exportSubdeckApkg } from './buildSubdeckDecks';

describe('get_deck_preview of a connector deck with styled tags (#5812)', () => {
  beforeAll(() => {
    process.env.WORKSPACE_BASE = os.tmpdir();
  });

  it('shows the styled span from the built apkg', async () => {
    const apkg = await exportSubdeckApkg(
      'Styled',
      [
        {
          deck: 'Styled',
          cards: [
            {
              front: 'Question',
              back: '<span style="color:red">red</span>',
            },
          ],
        },
      ],
      { isFree: false }
    );
    const service = new ApkgPreviewService();
    const parsed = await service.parse('styled-preview-test', apkg);
    const [card] = service.getCardsPage(parsed, 0, 10, '').cards;

    const span = cheerio.load(card.back, null, false)('span[style]');
    expect(span.attr('style')).toBe('color:red');
    expect(span.text()).toBe('red');
    expect(card.back).not.toContain('&lt;span');
  }, 30_000);
});
