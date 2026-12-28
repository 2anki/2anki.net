import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

beforeEach(() => setupTests());

function backOf(title: string, body: string): string | undefined {
  const html = `<!DOCTYPE html><html><head><title>t</title></head><body><article class="page sans"><div class="page-body">${body}</div></article></body></html>`;
  const parser = new DeckParser({
    name: 'short-titles.html',
    settings: new CardOption({ cherry: 'false' }),
    files: [{ name: 'short-titles.html', contents: html }],
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
  return parser.payload
    .flatMap((deck) => deck.cards)
    .find((card) => card.name.replace(/<[^>]+>/g, '').trim() === title)?.back;
}

const regularToggle =
  '<ul class="toggle"><li><details open=""><summary>Define osmosis</summary><p>Movement of water</p></details></li></ul>';

const toggleHeading = (title: string, answer: string) =>
  `<details open=""><summary>${title}</summary><div class="indented">${answer}</div></details>`;

describe('Toggles whose title also appears in their markup or answer', () => {
  it.each(['su', 'a', 'class'])(
    'keeps the back of a bare toggle titled "%s"',
    (title) => {
      const back = backOf(
        title,
        `<details><summary>${title}</summary><p>Answer</p></details>`
      );

      expect(back).toBe('<p>Answer</p>');
    }
  );

  it.each(['su', 'a', 'class'])(
    'keeps the back of a Notion export toggle titled "%s"',
    (title) => {
      const back = backOf(
        title,
        `<ul class="toggle"><li><details id="b1" open=""><summary>${title}</summary><p>Answer</p></details></li></ul>`
      );

      expect(back).toBe('<p>Answer</p>');
    }
  );

  it.each([
    ['Cell', '<p>Cell membranes: a Cell wall</p>'],
    ['a', '<p class="x">Meaning a b</p>'],
  ])(
    'keeps the whole answer under a toggle heading titled "%s"',
    (title, answer) => {
      const back = backOf(title, toggleHeading(title, answer) + regularToggle);

      expect(back).toBe(answer);
    }
  );
});
