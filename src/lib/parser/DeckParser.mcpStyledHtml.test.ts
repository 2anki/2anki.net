import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';
import {
  McpCard,
  serializeCardsToMarkdown,
} from '../../services/mcp/serializeCardsToMarkdown';
import { mcpOptionsToCardSettings } from '../../services/mcp/mcpOptionsToCardSettings';

beforeEach(() => setupTests());

const parseCreateDeckCards = async (cards: McpCard[]) => {
  const workspace = new Workspace(true, 'fs');
  const parser = new DeckParser({
    name: 'deck.md',
    settings: new CardOption(mcpOptionsToCardSettings(undefined)),
    files: [{ name: 'deck.md', contents: serializeCardsToMarkdown(cards) }],
    noLimits: true,
    workspace,
  });
  await parser.writeDeckInfo(workspace);
  return parser.payload.flatMap((deck) => deck.cards);
};

describe('styled HTML in cards an MCP create_deck call sends (#5812)', () => {
  it('renders a styled paragraph on the front instead of showing its markup', async () => {
    const [card] = await parseCreateDeckCards([
      { front: "<p style='font-size:22px'><b>Hello</b></p>", back: 'World' },
    ]);

    expect(card.name).toContain('<p style="font-size:22px"><b>Hello</b></p>');
    expect(card.name).not.toContain('&lt;p');
  });

  it('renders styled div, span and pre on the back', async () => {
    const [card] = await parseCreateDeckCards([
      {
        front: 'Question',
        back: '<div style="color:red">Red <span style="font-weight:bold">bold</span></div> <pre style="font-family:monospace">code</pre>',
      },
    ]);

    expect(card.back).toContain(
      '<div style="color:red">Red <span style="font-weight:bold">bold</span></div>'
    );
    expect(card.back).toContain(
      '<pre style="font-family:monospace">code</pre>'
    );
    expect(card.back).not.toMatch(/&lt;\/?(div|span|pre)/);
  });

  it('drops event handler attributes and keeps a script escaped', async () => {
    const [card] = await parseCreateDeckCards([
      {
        front: 'Question',
        back: '<div onclick="alert(1)" style="color:red">Hi</div><script>alert(1)</script>',
      },
    ]);

    expect(card.back).toContain('<div style="color:red">Hi</div>');
    expect(card.back).not.toContain('onclick');
    expect(card.back).not.toContain('<script');
    expect(card.back).toContain('&lt;script&gt;');
  });

  it('keeps stray closing tags as text and keeps quoted font names', async () => {
    const [card] = await parseCreateDeckCards([
      {
        front: 'Question',
        back: '<span style="font-family:&quot;Arial&quot;; color:red">t</span> done</div></div>',
      },
    ]);

    expect(card.back).toContain(
      '<span style="font-family:&quot;Arial&quot;;color:red">t</span>'
    );
    expect(card.back).toContain('done&lt;/div&gt;&lt;/div&gt;');
    expect(card.back).not.toContain('</div>');
  });
});
