import os from 'os';
import * as cheerio from 'cheerio';
import ApkgPreviewService from '../ApkgPreviewService/ApkgPreviewService';
import { exportSubdeckApkg } from './buildSubdeckDecks';

// CustomExporter.save skips the Python packaging step under SKIP_CREATE_DECK
// (the CI server job sets it), so the buffer is not a real apkg there.
const describeWithPython = process.env.SKIP_CREATE_DECK
  ? describe.skip
  : describe;

describeWithPython(
  'get_deck_preview of a connector deck with styled tags (#5812)',
  () => {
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
  }
);
