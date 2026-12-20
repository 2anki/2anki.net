import { vi } from 'vitest';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

beforeEach(() => setupTests());

const DEPTHS = [20, 80];

function nestedPage(depth: number): string {
  let body = '<p>deepest</p>';
  for (let level = depth; level > 0; level--) {
    body = `<details class="toggle"><summary>Level ${level}</summary><div class="indented">${body}</div></details>`;
  }
  return `<!DOCTYPE html><html><head><title>t</title></head><body><article class="page sans"><div class="page-body">${body}</div></article></body></html>`;
}

function detailsHandedToToggleMode(depth: number): number {
  const spy = vi.spyOn(
    DeckParser.prototype as unknown as {
      applyToggleMode: (details: { length: number }) => void;
    },
    'applyToggleMode'
  );
  try {
    new DeckParser({
      name: 'notes.html',
      settings: new CardOption({
        cherry: 'true',
        'toggle-mode': 'open_toggle',
      }),
      files: [{ name: 'notes.html', contents: nestedPage(depth) }],
      noLimits: true,
      workspace: new Workspace(true, 'fs'),
    });
    return spy.mock.calls.reduce((sum, [details]) => sum + details.length, 0);
  } finally {
    spy.mockRestore();
  }
}

describe('toggle mode on a chain of nested cherry toggles', () => {
  it.each(DEPTHS)(
    'is handed each of the %i live details exactly once',
    (depth) => {
      expect(detailsHandedToToggleMode(depth)).toBe(depth);
    }
  );
});
