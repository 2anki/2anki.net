import { vi } from 'vitest';
import * as trackModule from '../../services/events/track';
import { buildConversionCacheKey } from './conversionResultCache';
import {
  CONVERSION_MODEL,
  PROMPT_VERSION,
  generateDeckInfo,
} from './ClaudeService';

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

const ZWJ = String.fromCodePoint(0x200d);
const SYNTHETIC_JOINER_WORD = `${String.fromCodePoint(0xd05, 0xd35, 0xd28, 0xd4d)}${ZWJ}`;
const SYNTHETIC_WORD_WITHOUT_JOINER = SYNTHETIC_JOINER_WORD.slice(0, -1);
const HALF_CHUNK = 'x'.repeat(19_990);

const CHUNKED_DOCUMENT = (heading: string) =>
  `<html><body><h1>${heading}</h1><p>${HALF_CHUNK} MARKONE ${HALF_CHUNK}</p><p>${HALF_CHUNK} MARKTWO ${HALF_CHUNK}</p><p>MARKTHREE ${HALF_CHUNK}</p></body></html>`;

const SINGLE_CHUNK_DOCUMENT = (heading: string) =>
  `<html><body><h1>${heading}</h1><p>Chlorophyll</p></body></html>`;

function answerEveryChunk() {
  mockStreamFn.mockImplementation(() => ({
    on: vi.fn().mockReturnThis(),
    finalMessage: vi.fn().mockResolvedValue({
      content: [
        {
          type: 'text',
          text: JSON.stringify([{ deck: 'Deck', cards: [{ q: 'Q', a: 'A' }] }]),
        },
      ],
      stop_reason: 'end_turn',
      usage: { input_tokens: 100, output_tokens: 50 },
    }),
  }));
}

async function keyAskedFor(html: string): Promise<string> {
  answerEveryChunk();
  const store = {
    get: vi.fn().mockResolvedValue(undefined),
    save: vi.fn().mockResolvedValue(undefined),
  };
  await generateDeckInfo(
    html,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { conversionResultCache: store }
  );
  return store.get.mock.calls[0][0] as string;
}

function keyFor(html: string, documentDeckName?: string): string {
  return buildConversionCacheKey({
    content: html,
    mediaFiles: [],
    provider: 'anthropic',
    model: CONVERSION_MODEL,
    promptVersion: PROMPT_VERSION,
    documentDeckName,
  });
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

describe('generateDeckInfo — cache key of a document named with a legacy joiner', () => {
  it('asks the cache for a key that holds the kept joiner on a chunked document', async () => {
    const html = CHUNKED_DOCUMENT(SYNTHETIC_JOINER_WORD);

    const key = await keyAskedFor(html);

    expect(key).toBe(keyFor(html, SYNTHETIC_JOINER_WORD));
  });

  it('asks for a different key than the one the name without its joiner gives', async () => {
    const html = CHUNKED_DOCUMENT(SYNTHETIC_JOINER_WORD);

    const key = await keyAskedFor(html);

    expect(key).not.toBe(keyFor(html, SYNTHETIC_WORD_WITHOUT_JOINER));
  });

  it('keeps asking for the dropped-joiner key when a Latin heading ends in a joiner', async () => {
    const html = CHUNKED_DOCUMENT(`Cells${ZWJ}`);

    const key = await keyAskedFor(html);

    expect(key).toBe(keyFor(html, 'Cells'));
  });

  it('asks for a key with no name on a single chunk, joiner or not', async () => {
    const html = SINGLE_CHUNK_DOCUMENT(SYNTHETIC_JOINER_WORD);

    const key = await keyAskedFor(html);

    expect(key).toBe(keyFor(html));
  });
});
