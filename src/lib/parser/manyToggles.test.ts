import { setupTests } from '../../test/configure-jest';
import { countWork } from '../../test/countWork';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

beforeEach(() => setupTests());

const SMALL = 250;
const LARGE = 1_000;
const MAX_RATIO = 6;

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

describe('a page of many toggles', () => {
  it('extracts cards from many toggles in linear time', () => {
    const settings = new CardOption({});
    const workFor = (toggles: number) =>
      countWork(() => {
        const html = page(toggles);
        return () => {
          parse(html, settings);
        };
      });
    expect(workFor(LARGE) / workFor(SMALL)).toBeLessThan(MAX_RATIO);
  }, 120_000);

  it('makes one card per toggle', () => {
    const parser = parse(page(SMALL), new CardOption({}));
    expect(parser.payload[0].cards).toHaveLength(SMALL);
  });
});
