import { vi } from 'vitest';
import { GoogleGenAI } from '@google/genai';

import { createGeminiCardModelProvider } from './geminiCardModel';
import type { CardModelProvider } from './CardModelProvider';
import { generateDeckInfoWithProvider } from '../ClaudeService';
import {
  createGeminiEdge,
  type GeminiEdge,
} from '../../../test/fakes/geminiEdge';

const IMAGE = { data: 'aW1hZ2U=', mediaType: 'image/png' as const };

const RAW_LATEX_REPLY = String.raw`[{"deck":"Math","cards":[{"q":"What is \(\frac{1}{2} + \frac{1}{2}\)?","a":"\(1\), and \(\alpha\) is a Greek letter"}]}]`;

const ESCAPED_LATEX_REPLY = JSON.stringify([
  {
    deck: 'Math',
    cards: [
      {
        q: String.raw`What is \(\frac{1}{2} + \frac{1}{2}\)?`,
        a: String.raw`\(1\), and \(\alpha\) is a Greek letter`,
      },
    ],
  },
]);

const LATEX_CARD = {
  name: String.raw`What is \(\frac{1}{2} + \frac{1}{2}\)?`,
  back: String.raw`\(1\), and \(\alpha\) is a Greek letter`,
};

let edge: GeminiEdge;
let provider: CardModelProvider;

beforeEach(() => {
  edge = createGeminiEdge();
  const client = new GoogleGenAI({
    apiKey: 'test-gemini-latex',
    httpOptions: { fetch: edge.fetch },
  });
  provider = createGeminiCardModelProvider(client, {
    alertOutOfCredit: vi.fn().mockResolvedValue(undefined),
    sleep: vi.fn().mockResolvedValue(undefined),
  });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function cardsFor(reply: string) {
  edge.answers.push({ text: reply });
  const decks = await generateDeckInfoWithProvider(
    provider,
    '<article><h1>Fractions</h1><p>Two halves make one.</p></article>',
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {}
  );
  return decks.flatMap((deck) => deck.cards);
}

describe('Gemini cards with LaTeX', () => {
  it('keeps the backslashes of LaTeX Gemini writes without JSON escaping', async () => {
    const cards = await cardsFor(RAW_LATEX_REPLY);

    expect(cards).toMatchObject([LATEX_CARD]);
  });

  it('keeps a correctly escaped LaTeX reply exactly as it was', async () => {
    const cards = await cardsFor(ESCAPED_LATEX_REPLY);

    expect(cards).toMatchObject([LATEX_CARD]);
  });

  it('still reads a newline and a quote escape outside math', async () => {
    const cards = await cardsFor(
      String.raw`[{"deck":"Math","cards":[{"q":"Say \"half\"\nthen \(\frac{1}{2}\)","a":"Tab\there\\"}]}]`
    );

    expect(cards).toMatchObject([
      {
        name: 'Say "half"\nthen ' + String.raw`\(\frac{1}{2}\)`,
        back: 'Tab\there\\',
      },
    ]);
  });

  it('keeps display math and other LaTeX commands that start like an escape', async () => {
    const cards = await cardsFor(
      String.raw`[{"deck":"Math","cards":[{"q":"\[\nabla \times \vec{B} = \beta\rho\]","a":"\(\theta \neq \tau\)"}]}]`
    );

    expect(cards).toMatchObject([
      {
        name: String.raw`\[\nabla \times \vec{B} = \beta\rho\]`,
        back: String.raw`\(\theta \neq \tau\)`,
      },
    ]);
  });
});

describe('which Gemini calls have their LaTeX escaped', () => {
  it.each([
    {
      name: 'readPdfPage',
      run: (p: CardModelProvider) =>
        p.readPdfPage({ image: IMAGE, prompt: 'Read it.', maxTokens: 8192 }),
    },
    {
      name: 'readPhoto',
      run: (p: CardModelProvider) =>
        p.readPhoto({ image: IMAGE, prompt: 'Read it.', maxTokens: 8192 }),
    },
  ])('$name returns the LaTeX as JSON-escaped text', async ({ run }) => {
    edge.answers.push({ text: RAW_LATEX_REPLY });

    const reply = await run(provider);

    expect(JSON.parse((reply as { text: string }).text)).toEqual(
      JSON.parse(ESCAPED_LATEX_REPLY)
    );
  });

  it.each([
    {
      name: 'writeChunkCards',
      run: (p: CardModelProvider) =>
        p.writeChunkCards({
          systemPrompt: 'Write cards.',
          documentPart: '<p>Halves.</p>',
          jobPart: '',
          maxTokens: 32768,
          onText: () => undefined,
        }),
    },
    {
      name: 'readPdfPage',
      run: (p: CardModelProvider) =>
        p.readPdfPage({ image: IMAGE, prompt: 'Read it.', maxTokens: 8192 }),
    },
    {
      name: 'readPhoto',
      run: (p: CardModelProvider) =>
        p.readPhoto({ image: IMAGE, prompt: 'Read it.', maxTokens: 8192 }),
    },
  ])(
    '$name returns a correctly escaped reply byte for byte',
    async ({ run }) => {
      const escaped = String.raw`[{"deck":"Math","cards":[{"q":"\\(\\frac{1}{2}\\)\n\"x\" \u00e9","a":"\\[\\alpha\\]"}]}]`;
      edge.answers.push({ text: escaped });

      const reply = await run(provider);

      expect((reply as { text: string }).text).toBe(escaped);
    }
  );

  it.each([
    {
      name: 'convertFile',
      run: (p: CardModelProvider) =>
        p.convertFile({
          systemPrompt: 'Convert.',
          parts: [{ type: 'text', text: 'As HTML.' }],
          maxTokens: 32768,
        }),
    },
    {
      name: 'chatTurn',
      run: (p: CardModelProvider) =>
        p.chatTurn({
          systemPrompt: 'Help.',
          turns: [{ role: 'user', content: 'Hi' }],
          maxTokens: 4096,
        }),
    },
    {
      name: 'suggestTags',
      run: (p: CardModelProvider) =>
        p.suggestTags({
          systemPrompt: 'Tag.',
          prompt: 'Cards',
          maxTokens: 512,
        }),
    },
    {
      name: 'designNoteType',
      run: (p: CardModelProvider) =>
        p.designNoteType({
          systemPrompt: 'Design.',
          turns: [{ role: 'user', content: 'A math card' }],
          maxTokens: 8192,
        }),
    },
  ])('$name returns the text as Gemini wrote it', async ({ run }) => {
    edge.answers.push({ text: RAW_LATEX_REPLY });

    const reply = await run(provider);

    expect((reply as { text: string }).text).toBe(RAW_LATEX_REPLY);
  });
});
