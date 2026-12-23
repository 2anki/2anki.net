import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { setupTests } from '../../test/configure-jest';
import {
  captureCards,
  UNCHANGED_PAGES,
} from './__fixtures__/togglesInOneListPages';

beforeEach(() => setupTests());

const golden: Record<string, { count: number; sha256: string }> = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '__fixtures__/toggleListCherry-golden.json'),
    'utf8'
  )
);

const NESTED_PAIR = 'one toggle holding a list of toggles and nested bullets';

// Marks every toggle, so Cherry-pick keeps them all.
const marked = (html: string) => html.replaceAll('<summary>', '<summary>🍒 ');

describe('Cherry-pick on pages with one toggle per list', () => {
  it.each(Object.keys(UNCHANGED_PAGES).filter((name) => name !== NESTED_PAIR))(
    'gives the cards recorded before the split: %s',
    async (name) => {
      const cards = await captureCards(marked(UNCHANGED_PAGES[name]()), {
        cherry: 'true',
      });

      expect({
        count: cards.length,
        sha256: createHash('sha256')
          .update(JSON.stringify(cards))
          .digest('hex'),
      }).toEqual(golden[name]);
    }
  );

  it('makes a card for both marked toggles of a nested list', async () => {
    const cards = await captureCards(marked(UNCHANGED_PAGES[NESTED_PAIR]()), {
      cherry: 'true',
    });

    expect(cards.map((card) => card.name)).toEqual([
      expect.stringContaining('Outer question'),
      expect.stringContaining('Inner one'),
      expect.stringContaining('Inner two'),
    ]);
  });
});
