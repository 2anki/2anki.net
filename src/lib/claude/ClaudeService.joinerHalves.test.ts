import { vi } from 'vitest';
import * as trackModule from '../../services/events/track';
import { generateDeckInfo } from './ClaudeService';

const { mockStreamFn } = vi.hoisted(() => ({ mockStreamFn: vi.fn() }));

vi.mock('@anthropic-ai/sdk', async () => {
  const actual =
    await vi.importActual<typeof import('@anthropic-ai/sdk')>(
      '@anthropic-ai/sdk'
    );
  return {
    ...actual,
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { messages: { stream: mockStreamFn } };
    }),
  };
});

interface StreamParams {
  messages: Array<{ content: Array<{ type: string; text: string }> }>;
}

function userText(params: StreamParams): string {
  return params.messages[0].content.map((block) => block.text).join('');
}

function streamOf(response: unknown) {
  return {
    on: vi.fn().mockReturnThis(),
    finalMessage: vi.fn().mockResolvedValue(response),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(trackModule, 'track').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a single chunk cut off at max_tokens with a legacy joiner name', () => {
  const withJoiner = String.fromCodePoint(0xd05, 0xd35, 0xd28, 0xd4d, 0x200d);
  const withoutJoiner = withJoiner.slice(0, -1);
  const half = (marker: string) => `<p>${marker} ${'z'.repeat(1_000)}</p>`;

  it('keeps the joiner when both halves answer without it', async () => {
    mockStreamFn.mockImplementation((params: StreamParams) => {
      const text = userText(params);
      if (text.includes('FIRSTHALF') && text.includes('SECONDHALF')) {
        return streamOf({
          content: [],
          stop_reason: 'max_tokens',
          usage: { input_tokens: 100, output_tokens: 32768 },
        });
      }
      const q = text.includes('FIRSTHALF') ? 'Q1' : 'Q2';
      return streamOf({
        content: [
          {
            type: 'text',
            text: JSON.stringify([
              { deck: withoutJoiner, cards: [{ q, a: 'A' }] },
            ]),
          },
        ],
        stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 50 },
      });
    });

    const decks = await generateDeckInfo(
      `<html><body><h1>${withJoiner}</h1>${half('FIRSTHALF')}${half('SECONDHALF')}</body></html>`,
      []
    );

    expect(decks.map((d) => d.name)).toEqual([withJoiner]);
    expect(decks[0].cards.map((c) => c.name).sort()).toEqual(['Q1', 'Q2']);
  });
});
