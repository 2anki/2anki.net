import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';
import {
  McpCard,
  serializeCardsToMarkdown,
} from '../../services/mcp/serializeCardsToMarkdown';
import { mcpOptionsToCardSettings } from '../../services/mcp/mcpOptionsToCardSettings';
import { uploadIdentityKey } from '../anki/uploadCardIdentity';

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

const parseMarkdownFile = async (contents: string | Buffer) => {
  const workspace = new Workspace(true, 'fs');
  const parser = new DeckParser({
    name: 'deck.md',
    settings: new CardOption(mcpOptionsToCardSettings(undefined)),
    files: [{ name: 'deck.md', contents }],
    noLimits: true,
    workspace,
  });
  await parser.writeDeckInfo(workspace);
  return parser.payload.flatMap((deck) => deck.cards);
};

describe('a connector deck held for a plan and claimed later', () => {
  it('restores styled tags from the stored markdown bytes', async () => {
    const stored = Buffer.from(
      serializeCardsToMarkdown([
        {
          front: 'Question',
          back: '<span style="color:red">red</span>\n<pre>a\n\n  b</pre>',
        },
      ]),
      'utf8'
    );

    const [card] = await parseMarkdownFile(stored);

    expect(card.back).toContain('<span style="color:red">red</span>');
    expect(card.back).toContain('<pre>a\n\n  b</pre>');
    expect(card.back).not.toContain('\uE000');
  });

  it('keeps styled tags as text in markdown stored before the deploy, which has no marks', async () => {
    const stored = Buffer.from(
      '## Question\n\n<span style="color:red">red</span>\n\n',
      'utf8'
    );

    const [card] = await parseMarkdownFile(stored);

    expect(card.back).toContain(
      '&lt;span style="color:red"&gt;red&lt;/span&gt;'
    );
    expect(card.back).not.toContain('<span');
  });
});

describe('note identity of connector cards with styled tags', () => {
  const asUploadMarkdown = (cards: McpCard[]) =>
    cards.map((card) => `## ${card.front}\n\n${card.back}\n\n`).join('');

  it('changes for a styled front, since the front is no longer escaped text', async () => {
    const cards = [
      { front: '<span style="color:red">Hello</span>', back: 'A' },
    ];
    const [connector] = await parseCreateDeckCards(cards);
    const [before] = await parseMarkdownFile(asUploadMarkdown(cards));

    expect(before.name).toContain('&lt;span');
    expect(uploadIdentityKey(connector)).not.toBe(uploadIdentityKey(before));
  });

  it('stays the same for a plain front', async () => {
    const cards = [
      { front: 'Hello', back: '<span style="color:red">A</span>' },
    ];
    const [connector] = await parseCreateDeckCards(cards);
    const [before] = await parseMarkdownFile(asUploadMarkdown(cards));

    expect(uploadIdentityKey(connector)).toBe(uploadIdentityKey(before));
  });
});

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
