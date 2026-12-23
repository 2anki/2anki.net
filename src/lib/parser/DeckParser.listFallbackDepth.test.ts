import { createHash } from 'node:crypto';
import fs from 'fs';
import path from 'path';
import { vi } from 'vitest';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Note from './Note';
import Workspace from './WorkSpace';
import {
  captureListFallbackOutput,
  LIST_FALLBACK_CASES,
  menuChainPage,
  toggleChainPage,
} from './__fixtures__/listFallbackPages';

const golden = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '__fixtures__', 'listFallback-golden.json'),
    'utf8'
  )
);

beforeEach(() => {
  setupTests();
  process.env.SKIP_CREATE_DECK = 'true';
});

afterEach(() => {
  vi.restoreAllMocks();
});

function parsePage(html: string): DeckParser {
  return new DeckParser({
    name: 'Lists.html',
    settings: new CardOption({
      ...CardOption.LoadDefaultOptions(),
      cherry: 'true',
    }),
    files: [{ name: 'Lists.html', contents: html }],
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
}

function fallbackNotes(html: string): Note[] {
  const spy = vi.spyOn(
    DeckParser.prototype as unknown as {
      extractCardsFromLists: (...args: unknown[]) => Note[];
    },
    'extractCardsFromLists'
  );
  parsePage(html);
  return spy.mock.results.flatMap((result) => result.value as Note[]);
}

function opensAtLevel(front: string, level: number): boolean {
  return new RegExp(
    `^<details[^>]*><summary[^>]*>Level ${level}</summary>`
  ).test(front);
}

describe('the unclassified list fallback keeps the cards main made', () => {
  it.each(LIST_FALLBACK_CASES.map((testCase) => [testCase.name, testCase]))(
    '%s',
    async (name, testCase) => {
      const fallback = vi.spyOn(
        DeckParser.prototype as unknown as {
          extractCardsFromLists: (...args: unknown[]) => Note[];
        },
        'extractCardsFromLists'
      );

      expect(
        await captureListFallbackOutput(testCase.html(), testCase.settings)
      ).toEqual(golden[name]);
      expect(fallback).toHaveBeenCalled();
    }
  );
});

describe('the unclassified list fallback on deeply nested lists', () => {
  it.each([
    [20, 210],
    [32, 528],
    [33, 528],
    [200, 528],
  ])(
    'builds a bounded number of list cards for a chain %i lists deep',
    (depth, expected) => {
      expect(fallbackNotes(toggleChainPage(depth))).toHaveLength(expected);
    }
  );

  it('keeps the cards main made for lists and items up to 32 deep on a chain 40 deep, in the same order', () => {
    const mainKept = JSON.parse(
      fs.readFileSync(
        path.join(
          __dirname,
          '__fixtures__',
          'listFallback-depth40-golden.json'
        ),
        'utf8'
      )
    );
    const kept = fallbackNotes(toggleChainPage(40)).map((note) => ({
      name: note.name,
      back: note.back,
    }));

    expect(kept).toHaveLength(mainKept.keptCount);
    expect(
      createHash('sha256').update(JSON.stringify(kept)).digest('hex')
    ).toBe(mainKept.keptSha256);
  });

  it('keeps items deeper than 32 lists inside the card of the item that holds them', () => {
    const fronts = fallbackNotes(toggleChainPage(40)).map((note) => note.name);

    const deepestOwnCard = fronts.filter((front) => opensAtLevel(front, 32));
    expect(deepestOwnCard).toHaveLength(32);
    expect(deepestOwnCard[0]).toMatch(/<summary[^>]*>Level 40<\/summary>/);
    expect(deepestOwnCard[0]).toContain('<p>deepest</p>');
    expect(fronts.some((front) => opensAtLevel(front, 33))).toBe(false);
  });

  it.each([
    [6, 6],
    [32, 32],
    [200, 32],
  ])(
    'builds a bounded number of cards for items nested %i deep without a list between them',
    (depth, expected) => {
      expect(fallbackNotes(menuChainPage(depth))).toHaveLength(expected);
    }
  );
});
