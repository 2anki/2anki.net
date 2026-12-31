import fs from 'node:fs';
import path from 'node:path';
import { vi } from 'vitest';

import { setupTests } from '../../test/configure-jest';
import { PrepareDeck } from '../../infrastracture/adapters/fileConversion/PrepareDeck';
import CardOption from './Settings/CardOption';
import Workspace from './WorkSpace';
import { PLAIN_TEXT_LINES_CASES } from './__fixtures__/plainTextLinesCases';

vi.mock(
  '../../services/observability/instrumentedAxios',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../services/observability/instrumentedAxios')
    >()),
    default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  })
);

const golden: Record<string, unknown> = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '__fixtures__', 'plainTextLines-golden.json'),
    'utf8'
  )
);

beforeEach(() => {
  setupTests();
});

async function capture(contents: string) {
  try {
    const result = await PrepareDeck({
      name: 'notes.txt',
      files: [{ name: 'notes.txt', contents: Buffer.from(contents) }],
      settings: new CardOption({ ...CardOption.LoadDefaultOptions() }),
      noLimits: false,
      workspace: new Workspace(true, 'fs'),
    });
    return (result?.deck ?? []).flatMap((deck) =>
      deck.cards.map((card) => ({
        deckName: deck.name,
        front: card.name,
        back: card.back,
      }))
    );
  } catch (error) {
    return { empty: (error as { reason?: string }).reason ?? 'thrown' };
  }
}

describe('a .txt with colon lines mixed in keeps the deck main recorded', () => {
  it('records every case', () => {
    expect(Object.keys(golden)).toEqual(Object.keys(PLAIN_TEXT_LINES_CASES));
  });

  it.each(Object.entries(PLAIN_TEXT_LINES_CASES))(
    '%s',
    async (name, contents) => {
      expect(await capture(contents)).toEqual(golden[name]);
    }
  );
});
