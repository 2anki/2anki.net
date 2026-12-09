import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

beforeEach(() => setupTests());

const SMALL = 250;
const LARGE = 2_000;
const SMALL_REPEATS = 8;
const MAX_RATIO = 20;

function page(toggles: number): string {
  const body = Array.from(
    { length: toggles },
    (_unused, index) =>
      `<ul class="toggle"><li><details open=""><summary>Term ${index}</summary><p>Definition ${index}</p></details></li></ul>`
  ).join('');
  return `<!DOCTYPE html><html><head><title>t</title></head><body><article class="page sans"><div class="page-body">${body}</div></article></body></html>`;
}

function parse(html: string, settings: CardOption): DeckParser {
  return new DeckParser({
    name: 'notes.html',
    settings,
    files: [{ name: 'notes.html', contents: html }],
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
}

function bestOfThree(run: () => void, repeats: number): number {
  let best = Number.POSITIVE_INFINITY;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const started = performance.now();
    for (let repeat = 0; repeat < repeats; repeat += 1) {
      run();
    }
    best = Math.min(best, (performance.now() - started) / repeats);
  }
  return best;
}

describe('a page of many toggles', () => {
  it('extracts cards from many toggles in linear time', () => {
    const settings = new CardOption({});
    const smallPage = page(SMALL);
    const largePage = page(LARGE);
    const small = bestOfThree(() => parse(smallPage, settings), SMALL_REPEATS);
    const large = bestOfThree(() => parse(largePage, settings), 1);
    expect(large / small).toBeLessThan(MAX_RATIO);
  }, 120_000);

  it('makes one card per toggle', () => {
    const parser = parse(page(SMALL), new CardOption({}));
    expect(parser.payload[0].cards).toHaveLength(SMALL);
  });
});
