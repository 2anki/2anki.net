import { vi } from 'vitest';
import {
  buildConversionCacheKey,
  withConversionResultCache,
  type ConversionCacheKeyInput,
  type ConversionResultCacheSave,
  type ConversionResultCacheStore,
} from './conversionResultCache';
import type { DeckInfo } from './ClaudeService';
import type { CardModelProviderId } from './providers/CardModelProvider';

function sampleDeck(front = 'q'): DeckInfo[] {
  return [
    {
      name: 'Deck',
      image: '',
      style: null,
      id: 1,
      settings: {},
      cards: [
        {
          name: front,
          back: 'a',
          tags: [],
          cloze: false,
          number: 0,
          enableInput: false,
          answer: '',
          media: [],
        },
      ],
    },
  ];
}

function baseKeyInput(): ConversionCacheKeyInput {
  return {
    content: '<h1>Cells</h1><p>The cell is the basic unit of life.</p>',
    mediaFiles: ['a.png'],
    userInstructions: undefined,
    cardStyle: undefined,
    cardSize: undefined,
    fieldMapping: undefined,
    comprehensive: false,
    isPaying: false,
    provider: 'anthropic',
    model: 'claude-sonnet-5',
    promptVersion: 'abc123',
  };
}

describe('buildConversionCacheKey — pinned against main', () => {
  it('builds the key main built for a single-chunk document', () => {
    expect(
      buildConversionCacheKey({
        content:
          '<html><body><h1>Photosynthesis</h1><p>Chlorophyll absorbs light.</p></body></html>',
        mediaFiles: ['diagram.png'],
        userInstructions: 'Keep cards short',
        cardStyle: 'cloze',
        cardSize: 'short',
        comprehensive: false,
        isPaying: true,
        provider: 'anthropic',
        model: 'claude-sonnet-5',
        promptVersion: '739e3b3a9fe0',
      })
    ).toBe('00bcf735a61000dfc0de7287f0051a6117d68a24581fed7b1ad9394d47a9b7d4');
  });

  it('builds a different key once a chunked document adds its deck name', () => {
    expect(
      buildConversionCacheKey({
        content:
          '<html><body><h1>Photosynthesis</h1><p>Chlorophyll absorbs light.</p></body></html>',
        mediaFiles: ['diagram.png'],
        userInstructions: 'Keep cards short',
        cardStyle: 'cloze',
        cardSize: 'short',
        comprehensive: false,
        isPaying: true,
        provider: 'anthropic',
        model: 'claude-sonnet-5',
        promptVersion: '739e3b3a9fe0',
        documentDeckName: 'Photosynthesis',
      })
    ).not.toBe(
      '00bcf735a61000dfc0de7287f0051a6117d68a24581fed7b1ad9394d47a9b7d4'
    );
  });
});

describe('buildConversionCacheKey', () => {
  it('returns a 64-character hex SHA-256 digest', () => {
    const key = buildConversionCacheKey(baseKeyInput());
    expect(key).toMatch(/^[a-f0-9]{64}$/);
  });

  it('is deterministic for identical input', () => {
    expect(buildConversionCacheKey(baseKeyInput())).toBe(
      buildConversionCacheKey(baseKeyInput())
    );
  });

  it('changes when the content changes', () => {
    const other = { ...baseKeyInput(), content: 'different content' };
    expect(buildConversionCacheKey(other)).not.toBe(
      buildConversionCacheKey(baseKeyInput())
    );
  });

  it('changes when the model changes', () => {
    const other = { ...baseKeyInput(), model: 'claude-opus-5' };
    expect(buildConversionCacheKey(other)).not.toBe(
      buildConversionCacheKey(baseKeyInput())
    );
  });

  it('changes when the prompt version changes', () => {
    const other = { ...baseKeyInput(), promptVersion: 'deadbeef' };
    expect(buildConversionCacheKey(other)).not.toBe(
      buildConversionCacheKey(baseKeyInput())
    );
  });

  it.each([
    ['userInstructions', { userInstructions: 'make them shorter' }],
    ['cardStyle', { cardStyle: 'heading-driven' }],
    ['cardSize', { cardSize: 'detailed' }],
    ['comprehensive', { comprehensive: true }],
    ['isPaying', { isPaying: true }],
    ['mediaFiles', { mediaFiles: ['a.png', 'b.png'] }],
    [
      'fieldMapping',
      {
        fieldMapping: {
          templateName: 'Basic',
          fields: [{ name: 'Front', instruction: 'the question' }],
        },
      },
    ],
  ])('changes when %s changes', (_label, override) => {
    const other = { ...baseKeyInput(), ...override } as ConversionCacheKeyInput;
    expect(buildConversionCacheKey(other)).not.toBe(
      buildConversionCacheKey(baseKeyInput())
    );
  });

  it('ignores CRLF vs LF line endings in the content', () => {
    const lf = { ...baseKeyInput(), content: 'line one\nline two' };
    const crlf = { ...baseKeyInput(), content: 'line one\r\nline two' };
    expect(buildConversionCacheKey(crlf)).toBe(buildConversionCacheKey(lf));
  });

  it('ignores surrounding whitespace in the content', () => {
    const trimmed = { ...baseKeyInput(), content: 'body' };
    const padded = { ...baseKeyInput(), content: '  \n body \n  ' };
    expect(buildConversionCacheKey(padded)).toBe(
      buildConversionCacheKey(trimmed)
    );
  });
});

describe('buildConversionCacheKey — provider', () => {
  const otherProviders: CardModelProviderId[] = ['openai', 'gemini', 'mistral'];

  it.each(otherProviders)(
    'gives %s a different key than anthropic for the same input',
    (provider) => {
      expect(buildConversionCacheKey({ ...baseKeyInput(), provider })).not.toBe(
        buildConversionCacheKey(baseKeyInput())
      );
    }
  );

  it('gives every provider its own key for the same input', () => {
    const keys = [...otherProviders, 'anthropic' as const].map((provider) =>
      buildConversionCacheKey({ ...baseKeyInput(), provider })
    );
    expect(new Set(keys).size).toBe(4);
  });
});

describe('withConversionResultCache — two providers, one store', () => {
  function inMemoryStore(): ConversionResultCacheStore<DeckInfo[]> {
    const entries = new Map<string, DeckInfo[]>();
    return {
      get: (key) => Promise.resolve(entries.get(key)),
      save: (entry) => {
        entries.set(entry.key, entry.result);
        return Promise.resolve();
      },
    };
  }

  it('does not serve a deck one provider wrote to a user of another', async () => {
    const store = inMemoryStore();
    await withConversionResultCache(store, baseKeyInput(), () =>
      Promise.resolve(sampleDeck('written-by-anthropic'))
    );
    const computeForOpenAi = vi
      .fn()
      .mockResolvedValue(sampleDeck('written-by-openai'));

    const result = await withConversionResultCache(
      store,
      { ...baseKeyInput(), provider: 'openai' },
      computeForOpenAi
    );

    expect(computeForOpenAi).toHaveBeenCalledTimes(1);
    expect(result).toEqual(sampleDeck('written-by-openai'));
  });

  it('still serves the same provider its own cached deck', async () => {
    const store = inMemoryStore();
    await withConversionResultCache(store, baseKeyInput(), () =>
      Promise.resolve(sampleDeck('written-by-anthropic'))
    );
    const compute = vi.fn();

    const result = await withConversionResultCache(
      store,
      baseKeyInput(),
      compute
    );

    expect(compute).not.toHaveBeenCalled();
    expect(result).toEqual(sampleDeck('written-by-anthropic'));
  });
});

describe('withConversionResultCache', () => {
  const keyInput = baseKeyInput();

  it('computes without touching the cache when no store is provided', async () => {
    const compute = vi.fn().mockResolvedValue(sampleDeck());
    const result = await withConversionResultCache(
      undefined,
      keyInput,
      compute
    );
    expect(compute).toHaveBeenCalledTimes(1);
    expect(result).toEqual(sampleDeck());
  });

  it('computes and saves on a cache miss', async () => {
    const saves: ConversionResultCacheSave<DeckInfo[]>[] = [];
    const store: ConversionResultCacheStore<DeckInfo[]> = {
      get: vi.fn().mockResolvedValue(undefined),
      save: vi.fn(async (entry) => {
        saves.push(entry);
      }),
    };
    const compute = vi.fn().mockResolvedValue(sampleDeck());

    const result = await withConversionResultCache(store, keyInput, compute);

    expect(compute).toHaveBeenCalledTimes(1);
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(saves[0]).toMatchObject({
      key: buildConversionCacheKey(keyInput),
      model: keyInput.model,
      promptVersion: keyInput.promptVersion,
      result: sampleDeck(),
    });
    expect(result).toEqual(sampleDeck());
  });

  it('returns the result without saving it when it may not be cached', async () => {
    const store: ConversionResultCacheStore<DeckInfo[]> = {
      get: vi.fn().mockResolvedValue(undefined),
      save: vi.fn(),
    };
    const compute = vi.fn().mockResolvedValue(sampleDeck());

    const result = await withConversionResultCache(
      store,
      keyInput,
      compute,
      () => false
    );

    expect(compute).toHaveBeenCalledTimes(1);
    expect(store.save).not.toHaveBeenCalled();
    expect(result).toEqual(sampleDeck());
  });

  it('returns the cached decks without computing on a hit', async () => {
    const cached = sampleDeck('cached-front');
    const store: ConversionResultCacheStore<DeckInfo[]> = {
      get: vi.fn().mockResolvedValue(cached),
      save: vi.fn(),
    };
    const compute = vi.fn();

    const result = await withConversionResultCache(store, keyInput, compute);

    expect(compute).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
    expect(result).toEqual(cached);
  });

  it('falls through to a fresh conversion when the cache read throws', async () => {
    const store: ConversionResultCacheStore<DeckInfo[]> = {
      get: vi.fn().mockRejectedValue(new Error('db down')),
      save: vi.fn().mockResolvedValue(undefined),
    };
    const compute = vi.fn().mockResolvedValue(sampleDeck());

    const result = await withConversionResultCache(store, keyInput, compute);

    expect(compute).toHaveBeenCalledTimes(1);
    expect(result).toEqual(sampleDeck());
  });

  it('still returns the conversion when the cache write throws', async () => {
    const store: ConversionResultCacheStore<DeckInfo[]> = {
      get: vi.fn().mockResolvedValue(undefined),
      save: vi.fn().mockRejectedValue(new Error('write failed')),
    };
    const compute = vi.fn().mockResolvedValue(sampleDeck());

    const result = await withConversionResultCache(store, keyInput, compute);

    expect(compute).toHaveBeenCalledTimes(1);
    expect(result).toEqual(sampleDeck());
  });
});
