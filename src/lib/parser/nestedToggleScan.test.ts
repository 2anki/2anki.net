import { vi } from 'vitest';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

beforeEach(() => setupTests());

const DEPTHS = [20, 200];
const CHERRY = '&#x1F352;';

function nestedPage(depth: number): string {
  let body = '<p>deepest</p>';
  for (let level = depth; level > 0; level--) {
    const marker = level === 1 ? `${CHERRY} ` : '';
    body = `<details class="toggle"><summary>${marker}Level ${level}</summary><div class="indented">${body}</div></details>`;
  }
  return `<!DOCTYPE html><html><head><title>t</title></head><body><article class="page sans"><div class="page-body">${body}</div></article></body></html>`;
}

function parse(depth: number): DeckParser {
  return new DeckParser({
    name: 'notes.html',
    settings: new CardOption({
      cherry: 'true',
      'toggle-mode': 'open_toggle',
    }),
    files: [{ name: 'notes.html', contents: nestedPage(depth) }],
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
}

interface Handed {
  total: number;
  distinct: number;
}

function detailsHandedToToggleMode(depth: number): Handed {
  const spy = vi.spyOn(
    DeckParser.prototype as unknown as {
      applyToggleMode: (details: ArrayLike<unknown>) => void;
    },
    'applyToggleMode'
  );
  try {
    parse(depth);
    const handed = spy.mock.calls.flatMap(([details]) => Array.from(details));
    return { total: handed.length, distinct: new Set(handed).size };
  } finally {
    spy.mockRestore();
  }
}

describe('toggle mode on a chain of nested cherry toggles', () => {
  it('keeps only the cherry-marked outermost toggle as a card', () => {
    expect(parse(DEPTHS[0]).payload[0].cards).toHaveLength(1);
  });

  it.each(DEPTHS)(
    'is handed each of the %i live details exactly once',
    (depth) => {
      expect(detailsHandedToToggleMode(depth)).toEqual({
        total: depth,
        distinct: depth,
      });
    }
  );
});
