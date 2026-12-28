import fs from 'node:fs';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

const workspaces: Workspace[] = [];
const skipCreateDeck = process.env.SKIP_CREATE_DECK;

beforeEach(() => {
  setupTests();
  process.env.SKIP_CREATE_DECK = 'true';
});

afterEach(() => {
  if (skipCreateDeck === undefined) {
    delete process.env.SKIP_CREATE_DECK;
  } else {
    process.env.SKIP_CREATE_DECK = skipCreateDeck;
  }
  for (const used of workspaces.splice(0)) {
    fs.rmSync(used.location, { recursive: true, force: true });
  }
});

function toggle(front: string, back: string): string {
  return `<ul class="toggle"><li><details open=""><summary>${front}</summary>${back}</details></li></ul>`;
}

function capitalsWithTypedAnswers(heavyBack: string) {
  const html = `<html><head><title>Capitals</title></head><body><article class="page sans"><header><h1 class="page-title">Capitals</h1></header><div class="page-body">
${toggle('Capital of France', '<p>Paris</p>')}
${toggle('Second city of France', heavyBack)}
</div></article></body></html>`;
  const workspace = new Workspace(true, 'fs');
  workspaces.push(workspace);
  return {
    workspace,
    parser: new DeckParser({
      name: 'capitals.html',
      settings: new CardOption({
        cherry: 'false',
        cloze: 'false',
        'enable-input': 'true',
      }),
      files: [{ name: 'capitals.html', contents: html }],
      noLimits: true,
      workspace,
    }),
  };
}

const NESTED_SPANS = 990;
const EMPTY_TAGS = 30_400;

describe('typed answers on a deck with a back past the tag work limit', () => {
  it('leaves that card untyped and still types an ordinary back', async () => {
    const heavyBack = `${'<span>'.repeat(NESTED_SPANS)}Lyon${'<i></i>'.repeat(EMPTY_TAGS)}`;
    const { parser, workspace } = capitalsWithTypedAnswers(heavyBack);
    await parser.build(workspace);

    const [ordinary, heavy] = parser.payload[0].cards;
    expect(ordinary.enableInput).toBe(true);
    expect(ordinary.answer).toBe('Paris');
    expect(heavy.enableInput).toBe(false);
    expect(heavy.answer).toBe('');
    expect(heavy.name).not.toContain('{{type:Input}}');
  }, 60_000);
});
