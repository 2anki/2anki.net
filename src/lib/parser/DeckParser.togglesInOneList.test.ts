import { createHash } from 'node:crypto';
import fs from 'fs';
import path from 'path';

import { setupTests } from '../../test/configure-jest';
import {
  captureCards,
  MULTI_TOGGLE_LIST_PAGES,
  TOGGLE_LIST_OPTIONS,
  UNCHANGED_PAGES,
} from './__fixtures__/togglesInOneListPages';

const golden = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '__fixtures__', 'togglesInOneList-golden.json'),
    'utf8'
  )
);

beforeEach(() => {
  setupTests();
  process.env.SKIP_CREATE_DECK = 'true';
});

const combinations = Object.keys(MULTI_TOGGLE_LIST_PAGES).flatMap((page) =>
  Object.keys(TOGGLE_LIST_OPTIONS).map((option) => [page, option])
);

describe('several toggles in one ul.toggle', () => {
  it.each(combinations)(
    '%s with %s options gives one card per toggle',
    async (page, option) => {
      const cards = await captureCards(
        MULTI_TOGGLE_LIST_PAGES[page],
        TOGGLE_LIST_OPTIONS[option]
      );

      expect(cards.map(({ name, back }) => ({ name, back }))).toEqual([
        {
          name: "<div class='toggle'>Question one</div>",
          back: '<p>Answer one</p>',
        },
        {
          name: "<div class='toggle'>Question two</div>",
          back: '<p>Answer two</p>',
        },
        {
          name: "<div class='toggle'>Question three</div>",
          back: '<p>Answer three</p>',
        },
      ]);
    }
  );

  it.each(combinations)(
    '%s with %s options keeps the card main gave the first toggle, guid and block id included',
    async (page, option) => {
      const cards = await captureCards(
        MULTI_TOGGLE_LIST_PAGES[page],
        TOGGLE_LIST_OPTIONS[option]
      );

      expect(cards[0]).toEqual(
        golden.mainMultiToggleCards[`${page} :: ${option}`][0]
      );
    }
  );

  it.each(combinations)(
    '%s with %s options gives every toggle its own identity',
    async (page, option) => {
      const cards = await captureCards(
        MULTI_TOGGLE_LIST_PAGES[page],
        TOGGLE_LIST_OPTIONS[option]
      );
      const identities = cards.map((card) => card.notionId ?? card.guid);

      expect(new Set(identities).size).toBe(3);
    }
  );

  it('keeps the three cards main already made for a bare list with all off', async () => {
    const cards = await captureCards(
      MULTI_TOGGLE_LIST_PAGES['bare ul.toggle'],
      TOGGLE_LIST_OPTIONS['all off']
    );

    expect(cards).toEqual(
      golden.mainMultiToggleCards['bare ul.toggle :: all off']
    );
  });

  it('keeps the plain item out of the cards', async () => {
    const cards = await captureCards(
      MULTI_TOGGLE_LIST_PAGES['ul.toggle with a plain item between toggles'],
      TOGGLE_LIST_OPTIONS.defaults
    );

    expect(
      cards.some(
        (card) =>
          card.name.includes('A plain line') ||
          card.back.includes('A plain line')
      )
    ).toBe(false);
  });
});

describe('pages without several toggles in one list match main', () => {
  const unchangedRuns = Object.keys(UNCHANGED_PAGES).flatMap((page) =>
    Object.keys(TOGGLE_LIST_OPTIONS).map((option) => [page, option])
  );

  it.each(unchangedRuns)('%s with %s options', async (page, option) => {
    const cards = await captureCards(
      UNCHANGED_PAGES[page](),
      TOGGLE_LIST_OPTIONS[option]
    );

    expect({
      count: cards.length,
      sha256: createHash('sha256').update(JSON.stringify(cards)).digest('hex'),
    }).toEqual(golden.unchanged[`${page} :: ${option}`]);
  });
});
