import { setupTests } from '../../test/configure-jest';
import { mcpOptionsToCardSettings } from '../../services/mcp/mcpOptionsToCardSettings';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

beforeEach(() => setupTests());

function page(summary: string, back: string): string {
  return `<html><head><title>Sums</title></head><body><article class="page sans"><header><h1 class="page-title">Sums</h1></header><div class="page-body"><ul class="toggle"><li><details open=""><summary>${summary}</summary>${back}</details></li></ul></div></article></body></html>`;
}

async function firstCard(html: string, options: Record<string, string>) {
  const workspace = new Workspace(true, 'fs');
  const parser = new DeckParser({
    name: 'sums.html',
    settings: new CardOption({ cherry: 'false', ...options }),
    files: [{ name: 'sums.html', contents: html }],
    noLimits: true,
    workspace,
  });
  await parser.writeDeckInfo(workspace);
  return parser.payload[0].cards[0];
}

describe('typed-answer cards, as the card types docs describe them', () => {
  it('types the bold word in the toggle title, with Cloze Deletion on by default', async () => {
    const card = await firstCard(
      page('What is 21 + 21 = <strong>42</strong>', ''),
      { 'enable-input': 'true' }
    );

    expect(card).toMatchObject({ enableInput: true, answer: '42' });
    expect(card.name).not.toContain('42');
  });

  it('keeps bold text on the back as a basic card while Cloze Deletion is on', async () => {
    const card = await firstCard(
      page('What is 21 + 21?', '<p><strong>42</strong></p>'),
      { 'enable-input': 'true' }
    );

    expect(card.enableInput).toBe(false);
    expect(card.answer).toBe('');
    expect(card.back).toBe('<p>42</p>');
  });

  it.each(['<p>42</p>', '<p><strong>42</strong></p>'])(
    'types the short one-line back %s once Cloze Deletion is off',
    async (back) => {
      const card = await firstCard(page('What is 21 + 21?', back), {
        'enable-input': 'true',
        cloze: 'false',
      });

      expect(card).toMatchObject({ enableInput: true, answer: '42' });
    }
  );

  it('keeps the cloze when the title has both code and bold text', async () => {
    const card = await firstCard(
      page('<code>Ribosomes</code> build <strong>proteins</strong>', ''),
      { 'enable-input': 'true' }
    );

    expect(card.cloze).toBe(true);
    expect(card.name).toContain('{{c1::Ribosomes}}');
  });

  it.each([
    ['Cloze Deletion off', { 'enable-input': 'true', cloze: 'false' }],
    ['an MCP noteType input', mcpOptionsToCardSettings({ noteType: 'input' })],
  ])(
    'lets the typed answer win when the title has both code and bold text with %s',
    async (_label, options) => {
      const card = await firstCard(
        page('<code>Ribosomes</code> build <strong>proteins</strong>', ''),
        options
      );

      expect(card).toMatchObject({
        enableInput: true,
        cloze: false,
        answer: 'proteins',
      });
      expect(card.name).toContain('<code>Ribosomes</code>');
      expect(card.name).not.toContain('{{c1::');
    }
  );
});
