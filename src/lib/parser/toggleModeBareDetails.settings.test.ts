import * as cheerio from 'cheerio';

import { setupTests } from '../../test/configure-jest';
import { mcpOptionsToCardSettings } from '../../services/mcp/mcpOptionsToCardSettings';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

beforeEach(() => setupTests());

const BARE_DETAILS =
  '<details open=""><summary>🍒 Parent one</summary><p>Parent body</p><details open=""><summary>Child open</summary><p>Child body</p></details><details><summary>Child closed</summary><p>Closed body</p></details></details>' +
  '<details><summary>Plain sibling</summary><p>Sibling body</p></details>';

const PLAIN_HTML = `<!DOCTYPE html><html><head><title>t</title></head><body>${BARE_DETAILS}</body></html>`;

function parse(settings: Record<string, string>): DeckParser {
  return new DeckParser({
    name: 'notes.html',
    settings: new CardOption(settings),
    files: [{ name: 'notes.html', contents: PLAIN_HTML }],
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
}

function textOf(html: string): string {
  return cheerio.load(html).text().trim();
}

function fronts(parser: DeckParser): string[] {
  return parser.payload.flatMap((deck) =>
    deck.cards.map((card) => textOf(card.name))
  );
}

function backOf(parser: DeckParser, front: string): string {
  const card = parser.payload
    .flatMap((deck) => deck.cards)
    .find((candidate) => textOf(candidate.name) === front);
  return card?.back ?? '';
}

function nestedOnParent(
  parser: DeckParser
): { summary: string; open: boolean }[] {
  const $ = cheerio.load(backOf(parser, '🍒 Parent one'));
  return $('details')
    .toArray()
    .map((details) => ({
      summary: $(details).children('summary').first().text().trim(),
      open: $(details).is('[open]'),
    }));
}

describe('toggle mode on bare details under each card setting', () => {
  it('closes the nested toggles when no settings are sent (toggle-mode defaults to close_toggle)', () => {
    expect(nestedOnParent(parse({}))).toEqual([
      { summary: 'Child open', open: false },
      { summary: 'Child closed', open: false },
    ]);
  });

  it('closes the nested toggles for an MCP convert call with no options', () => {
    const settings = mcpOptionsToCardSettings(undefined) as Record<
      string,
      string
    >;
    expect(nestedOnParent(parse(settings))).toEqual([
      { summary: 'Child open', open: false },
      { summary: 'Child closed', open: false },
    ]);
  });

  it.each(['open_toggle', 'close_toggle'])(
    'keeps the back to the parent body with the shipped defaults (one toggle per card on) and %s',
    (mode) => {
      const parser = parse({
        ...CardOption.LoadDefaultOptions(),
        'toggle-mode': mode,
      });
      expect(backOf(parser, '🍒 Parent one')).toBe('<p>Parent body</p>');
    }
  );

  it.each([
    ['open_toggle', true],
    ['close_toggle', false],
  ])(
    'applies %s to the nested toggles on the cherry-picked card',
    (mode, open) => {
      const parser = parse({ cherry: 'true', 'toggle-mode': mode });
      expect(fronts(parser)).toEqual(['🍒 Parent one']);
      expect(nestedOnParent(parser)).toEqual([
        { summary: 'Child open', open },
        { summary: 'Child closed', open },
      ]);
    }
  );

  it.each([
    ['open_toggle', true],
    ['close_toggle', false],
  ])(
    'applies %s to the nested toggles and promotes them to cards with promote-nested-toggles',
    (mode, open) => {
      const parser = parse({
        'promote-nested-toggles': 'true',
        'toggle-mode': mode,
      });
      expect(fronts(parser)).toEqual([
        '🍒 Parent one',
        'Child open',
        'Child closed',
        'Plain sibling',
      ]);
      expect(nestedOnParent(parser)).toEqual([
        { summary: 'Child open', open },
        { summary: 'Child closed', open },
      ]);
    }
  );
});
