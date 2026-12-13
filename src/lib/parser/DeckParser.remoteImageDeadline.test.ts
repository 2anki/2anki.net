import { vi } from 'vitest';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';
import { RemoteMediaDeadlineError } from '../../services/NotionService/helpers/RemoteMediaDeadlineError';

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const SIGNED_QUERY = '?X-Amz-Signature=secret-signature&expirationTimestamp=1';

beforeEach(() => {
  setupTests();
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function convertWithSlowHost(imageUrl: string, noLimits: boolean) {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const html = `<html><head><title>Deck</title></head><body><article>
<ul class="toggle"><li><details open="">
  <summary>Question</summary>
  <div><img src="${imageUrl}" /></div>
</details></li></ul>
</article></body></html>`;
  const parser = new DeckParser({
    name: 'deck.html',
    settings: new CardOption({ cherry: 'false' }),
    files: [{ name: 'deck.html', contents: html }],
    noLimits,
    workspace: new Workspace(true, 'fs'),
    remoteImageDownloads: async () => {
      throw new RemoteMediaDeadlineError(FIFTEEN_MINUTES_MS);
    },
  });
  await parser.writeDeckInfo(new Workspace(true, 'fs'));
  return {
    parser,
    card: parser.payload[0].cards[0],
    lines: warn.mock.calls.map((call) => String(call[0])),
  };
}

describe('remote image download deadline', () => {
  test.each([
    ['a paying', true],
    ['a free or signed-out', false],
  ])(
    'skips an image past the 15 minute deadline for %s user, keeps its link and still builds the card',
    async (_who, noLimits) => {
      const url = 'https://images.example.test/slow.png';

      const { parser, card, lines } = await convertWithSlowHost(url, noLimits);

      expect(card.back).toContain(url);
      expect(card.media).toHaveLength(0);
      expect(parser.droppedImageCount).toBe(1);
      expect(lines).toContain(
        '[remote-images] an image took longer than 900 s to download; the card keeps its link'
      );
      expect(lines.some((line) => line.includes('images.example.test'))).toBe(
        false
      );
    }
  );

  test('does not report a slow Notion image as an expired export link', async () => {
    const url = `https://file.notion.so/f/slow.png${SIGNED_QUERY}`;

    const { parser } = await convertWithSlowHost(url, true);

    expect(parser.droppedImageCount).toBe(1);
    expect(parser.expiredNotionImageCount).toBe(0);
  });
});
