import { vi, type MockInstance } from 'vitest';
import { APIConnectionError } from '@anthropic-ai/sdk';
import * as trackModule from '../../services/events/track';
import { createHash } from 'node:crypto';
import { AiCreditsExhaustedError } from './aiSpendGuard';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  looksLikeEmptyContentExplanation,
  EMPTY_CONTENT_USER_MESSAGE,
  parseDeckResponse,
  rewriteAudioAnchors,
  normalizeTag,
  SYSTEM_PROMPT,
  buildUserMessage,
  buildUserContentBlocks,
  buildFieldMappingPromptFragment,
  dedupeIdenticalCards,
  cardDedupeKey,
  cardFingerprint,
  collectExistingFronts,
  buildTopUpInstruction,
  sampleEvenly,
  createCrossFileDedupState,
  absorbFileIntoCrossFileDedup,
  collectNewFingerprints,
  describeRepairFailure,
  generateDeckInfo,
  AiCreditsTrippedWithSalvage,
  ClaudeParseError,
  ClaudeLargeSectionError,
  ClaudeRefusalError,
  CLAUDE_REFUSAL_USER_MESSAGE,
  LARGE_SECTION_USER_MESSAGE,
  ImageOnlyContentError,
  IMAGE_ONLY_USER_MESSAGE,
  resolveFloorV1Bounds,
  thinDecksToCeiling,
  allocateCeilingKeepCounts,
  expandCompactDeckInfo,
  bundledMediaName,
  countOfferedImagesNotUsed,
  type DeckInfo,
  type CardInfo,
  CHUNK_SIZE,
} from './ClaudeService';
import { prepareDocument } from './prepareDocument';

const QUARTER_CHUNK = CHUNK_SIZE / 4 - 20;

const FAKE_DECK_JSON = JSON.stringify([
  { deck: 'Test Deck', cards: [{ q: 'Q1', a: 'A1' }] },
]);

const { mockStreamFn, mockCreateFn } = vi.hoisted(() => ({
  mockStreamFn: vi.fn(),
  mockCreateFn: vi.fn(),
}));
const mockStream = {
  on: vi.fn().mockReturnThis(),
  finalMessage: vi.fn(),
};

vi.mock('@anthropic-ai/sdk', async () => {
  const actual =
    await vi.importActual<typeof import('@anthropic-ai/sdk')>(
      '@anthropic-ai/sdk'
    );
  return {
    ...actual,
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { messages: { stream: mockStreamFn, create: mockCreateFn } };
    }),
  };
});

function fakeResponse() {
  return {
    content: [{ type: 'text', text: FAKE_DECK_JSON }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 100, output_tokens: 50 },
  };
}

describe('looksLikeEmptyContentExplanation', () => {
  it('detects the reported empty-page explanation', () => {
    const cleaned =
      '{ }\n\nThe provided HTML content is a flashcard application interface template with UI elements (buttons, progress bars, card display areas) but has no actual question-and-answer content to convert into flashcards. The document consists only of structural elements like divs, buttons, and placeholder elements with IDs for dynamic content injection.';
    expect(looksLikeEmptyContentExplanation(cleaned)).toBe(true);
  });

  it('detects a variety of no-content phrasings', () => {
    const samples = [
      'I cannot find any flashcard material in this document.',
      "I couldn't find any question-and-answer pairs to extract.",
      'The page has no extractable flashcard content.',
      'Nothing to convert — the page appears to be a template.',
    ];
    for (const sample of samples) {
      expect(looksLikeEmptyContentExplanation(sample)).toBe(true);
    }
  });

  it('detects the model asking to be shown the content (prod refusal)', () => {
    const samples = [
      'I need to see the actual HTML content to convert it into Anki flashcards. The content field appears to be empty.',
      'Please provide the content you want me to turn into flashcards.',
      'Could you share the content you would like converted?',
      'No content was provided for me to convert.',
    ];
    for (const sample of samples) {
      expect(looksLikeEmptyContentExplanation(sample)).toBe(true);
    }
  });

  it('does not match a malformed but real attempt at JSON', () => {
    const truncated =
      '[{"deck":"Biology","cards":[{"q":"What is mitosis","a":"Cell div';
    expect(looksLikeEmptyContentExplanation(truncated)).toBe(false);
  });

  it('does not match an empty JSON array', () => {
    expect(looksLikeEmptyContentExplanation('[]')).toBe(false);
  });
});

describe('parseDeckResponse', () => {
  const deck = [{ deck: 'Test', cards: [{ q: 'Q', a: 'A' }] }];
  const deckJson = JSON.stringify(deck);

  it('parses clean JSON', () => {
    expect(parseDeckResponse(deckJson, deckJson, 0)).toEqual(deck);
  });

  it('parses JSON followed by Claude explanation prose (the prod failure pattern)', () => {
    const cleaned = `${deckJson}\n\nI've created flashcards for all key concepts.`;
    expect(parseDeckResponse(cleaned, cleaned, 0)).toEqual(deck);
  });

  it('parses [] followed by explanation text as an empty deck (downstream no-cards error handles it)', () => {
    const cleaned =
      '[]\n\nThe document appears to be a course overview with no actual Q&A content to convert. I cannot find any flashcard material.';
    expect(parseDeckResponse(cleaned, cleaned, 0)).toEqual([]);
  });

  it('throws ClaudeLargeSectionError for truncated/invalid JSON', () => {
    const cleaned = '[{"deck":"Bio","cards":[{"q":"What is';
    expect(() => parseDeckResponse(cleaned, cleaned, 0)).toThrow(
      ClaudeLargeSectionError
    );
  });

  it('throws ClaudeLargeSectionError when there is no ] at all', () => {
    expect(() => parseDeckResponse('not json', 'not json', 0)).toThrow(
      ClaudeLargeSectionError
    );
  });

  it('recovers a card whose value contains an unescaped ASCII " (the German-quote prod failure)', () => {
    // Claude emits raw ASCII " when source HTML has „kaputt macht" (German low/high quotes).
    // The premature " closes the string and JSON.parse dies on the following character.
    const broken =
      '[{"deck":"Corporate Finance","cards":[{"q":"Erkläre","a":"Linie „kaputt macht".</p> mehr text"}]}]';
    expect(() => JSON.parse(broken)).toThrow();
    const parsed = parseDeckResponse(broken, broken, 0);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].deck).toBe('Corporate Finance');
    expect(parsed[0].cards).toHaveLength(1);
    expect(parsed[0].cards[0].q).toBe('Erkläre');
    expect(parsed[0].cards[0].a).toContain('kaputt macht');
  });

  it('recovers a card where prose after an unescaped inner " contains a colon (the „Dreieck" prod failure)', () => {
    // jsonrepair alone survives a simple inner quote, but when the prose after
    // the quote contains a colon or parenthesis it mis-tokenizes and throws.
    const broken =
      '[{"deck":"Stadt","cards":[{"q":"Wofür ist der Bericht „Der Umzug" (2016) relevant?","a":"Drei Orte bilden das „Dreieck der Wissenschaft": <b>Campus</b> und mehr."}]}]';
    expect(describeRepairFailure(broken)).toBe('recoverable');
    const parsed = parseDeckResponse(broken, broken, 0);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].cards).toHaveLength(1);
    expect(parsed[0].cards[0].q).toContain('Der Umzug');
    expect(parsed[0].cards[0].q).toContain('(2016) relevant?');
    expect(parsed[0].cards[0].a).toContain('Dreieck der Wissenschaft');
    expect(parsed[0].cards[0].a).toContain('<b>Campus</b>');
  });

  it('throws the actionable large-section error when a repaired chunk yields no usable card', () => {
    const unrepairable = '[{"deck":"X","cards":[{"q":"a","a"';
    expect(describeRepairFailure(unrepairable)).toBe('no-usable-card');
    expect(() => parseDeckResponse(unrepairable, unrepairable, 0)).toThrow(
      ClaudeLargeSectionError
    );
  });

  it('gives a large multi-chunk response that jsonrepair throws on its own actionable message, not claude_parse_failed', () => {
    const cards = Array.from(
      { length: 60 },
      (_, i) =>
        `{"q":"Synthetic question number ${i}","a":"Synthetic answer number ${i}"}`
    ).join(',');
    const bigChunk = `[{"deck":"Chapter","cards":[${cards}]}] } } { ]`;
    expect(describeRepairFailure(bigChunk)).toBe('jsonrepair-threw');
    expect(looksLikeEmptyContentExplanation(bigChunk)).toBe(false);
    let caught: unknown;
    try {
      parseDeckResponse(bigChunk, bigChunk, 2);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ClaudeLargeSectionError);
    expect((caught as Error).message).toBe(LARGE_SECTION_USER_MESSAGE);
    expect((caught as Error).message).not.toBe('claude_parse_failed');
  });

  it.each([
    ['SOH 0x01', 0x01],
    ['BEL 0x07', 0x07],
    ['VT 0x0b', 0x0b],
    ['ESC 0x1b', 0x1b],
    ['US 0x1f', 0x1f],
  ])(
    'recovers a card whose value contains a stray %s control char (PDF-extraction prod failure)',
    (_label, code) => {
      const ctrl = String.fromCharCode(code);
      const broken = `[{"deck":"Politisches System","cards":[{"q":"Was ist${ctrl}Gewaltenteilung?","a":"Die Trennung der Gewalten"}]}]`;
      expect(() => JSON.parse(broken)).toThrow();
      const parsed = parseDeckResponse(broken, broken, 0);
      expect(parsed).toHaveLength(1);
      expect(parsed[0].cards).toHaveLength(1);
      expect(parsed[0].cards[0].q).toContain('Gewaltenteilung');
      expect(parsed[0].cards[0].a).toBe('Die Trennung der Gewalten');
    }
  );

  it('preserves legal newlines and tabs while escaping stray control chars', () => {
    const ctrl = String.fromCharCode(0x0b);
    const broken = `[{"deck":"D","cards":[{"q":"Line one\nLine${ctrl}two","a":"Tab\there"}]}]`;
    expect(() => JSON.parse(broken)).toThrow();
    const parsed = parseDeckResponse(broken, broken, 0);
    expect(parsed[0].cards[0].q).toContain('Line one\nLine');
    expect(parsed[0].cards[0].a).toBe('Tab\there');
  });

  it('uses the rewritten array when the model abandons a broken one (the "Let me redo this" prod failure)', () => {
    const cleaned =
      '[{"deck":"Chapter 9","cards":[[][0]]}]\n\nLet me redo this properly.\n\n' +
      '[{"deck":"Chapter 9","cards":[{"q":"Why do rods work at night?","a":"They respond to dim light."}]}]';

    expect(parseDeckResponse(cleaned, cleaned, 0)).toEqual([
      {
        deck: 'Chapter 9',
        cards: [
          { q: 'Why do rods work at night?', a: 'They respond to dim light.' },
        ],
      },
    ]);
  });

  it('prefers the rewrite over the cards of a half-written first attempt', () => {
    const cleaned =
      '[{"deck":"Pharmacology","cards":[{"q":"What is tolerance?","a":"A smaller response to the same dose."},{"q":"True or false: the same dose always","a":"Fa\n\n' +
      'Wait, let me redo this.\n\n' +
      '[{"deck":"Pharmacology","cards":[{"q":"What is tolerance?","a":"A smaller response to the same dose."},{"q":"Does the same dose always give the same response?","a":"No."}]}]';

    const parsed = parseDeckResponse(cleaned, cleaned, 0);

    expect(parsed).toHaveLength(1);
    expect(parsed[0].cards.map((card) => card.q)).toEqual([
      'What is tolerance?',
      'Does the same dose always give the same response?',
    ]);
  });

  it('keeps a complete first array when the rewrite after it is cut off', () => {
    const cleaned =
      '[{"deck":"Optics","cards":[{"q":"What bends light?","a":"A lens."},{"q":"What focuses it?","a":"The cornea.","tags":["eye"]}]}]\n\n' +
      'Let me redo this with tags.\n\n' +
      '[{"deck":"Optics","cards":[{"q":"What bends light?","a":"A lens.","tags":["lens"]},{"q":"What foc';

    const parsed = parseDeckResponse(cleaned, cleaned, 0);

    expect(parsed).toEqual([
      {
        deck: 'Optics',
        cards: [
          { q: 'What bends light?', a: 'A lens.' },
          { q: 'What focuses it?', a: 'The cornea.', tags: ['eye'] },
        ],
      },
    ]);
  });

  it('keeps the reply text out of every log level on an unrecoverable parse failure', () => {
    const spies = (['error', 'warn', 'info', 'log'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined)
    );
    try {
      const raw =
        '[{"deck":"PRIVATE-DECK","cards":[{"q":"PRIVATE-QUESTION","a"] PRIVATE-TRAILING: {"x"';
      expect(() => parseDeckResponse(raw, raw, 0)).toThrow(
        expect.objectContaining({ name: 'ClaudeLargeSectionError' })
      );
      const logged = JSON.stringify(spies.map((spy) => spy.mock.calls));
      expect(logged).toContain('[Claude] Failed to parse response as JSON');
      expect(logged).not.toContain('PRIVATE');
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  it('throws the empty-content error for a prose reply and logs none of it', () => {
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const raw =
        'PRIVATE-NOTE: The provided HTML content is a template but has no actual question-and-answer content to convert.';
      expect(() => parseDeckResponse(raw, raw, 0)).toThrow(
        expect.objectContaining({
          name: 'EmptyContentError',
          message: EMPTY_CONTENT_USER_MESSAGE,
        })
      );
      const summary = errorSpy.mock.calls.find(
        ([msg]) => msg === '[Claude] Failed to parse response as JSON'
      );
      expect(summary![1]).toMatchObject({ parseErrorPosition: null });
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('PRIVATE');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('keeps the reply text out of the log when the reply is valid JSON but not a deck array', () => {
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const raw = '{"deck":"PRIVATE-DECK"}';
      expect(() => parseDeckResponse(raw, raw, 0)).toThrow(
        expect.objectContaining({ name: 'ClaudeParseError' })
      );
      const summary = errorSpy.mock.calls.find(
        ([msg]) => msg === '[Claude] Response is not an array'
      );
      expect(summary![1]).toMatchObject({
        raw: { length: raw.length, sha256_prefix: expect.any(String) },
      });
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('PRIVATE');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('logs the stop reason and parse offset on an unrecoverable parse failure', () => {
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const raw = '[{"deck":"X","cards":[{"q":"a","a"';
      try {
        parseDeckResponse(raw, raw, 0, 'end_turn');
      } catch {
        // expected
      }
      const summary = errorSpy.mock.calls.find(
        ([msg]) => msg === '[Claude] Failed to parse response as JSON'
      );
      expect(summary![1]).toMatchObject({
        chunkIndex: 0,
        stopReason: 'end_turn',
        parseErrorPosition: expect.any(Number),
        raw: { length: raw.length, sha256_prefix: expect.any(String) },
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('recovers a cloze-only deck where every card has a: "" (cloze cards legitimately have no answer field)', () => {
    const broken =
      '[{"deck":"Cloze Test","cards":[{"q":"{{c1::Paris}} is the capital of France","a":"","cloze":true}]}]';
    expect(() => JSON.parse(broken)).not.toThrow();
    const withRepair = broken.slice(0, -2);
    expect(() => JSON.parse(withRepair)).toThrow();
    const clozeOnly =
      '[{"deck":"Cloze Test","cards":[{"q":"The {{c1::mitochondria}} is the powerhouse","a":"","cloze":true}]}';
    const parsed = parseDeckResponse(clozeOnly, clozeOnly, 0);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].deck).toBe('Cloze Test');
    expect(parsed[0].cards).toHaveLength(1);
    expect(parsed[0].cards[0].q).toContain('mitochondria');
    expect(parsed[0].cards[0].cloze).toBe(true);
  });

  it('tolerates leading, interior, and trailing whitespace inside the JSON portion', () => {
    const padded = `  \n\t${deckJson}   \n  `;
    expect(parseDeckResponse(padded, padded, 0)).toEqual(deck);
  });

  it('preserves literal backticks inside card content (nested-fence robustness)', () => {
    const withBackticks =
      '[{"deck":"Shell","cards":[{"q":"List files","a":"Run `ls -la` to see hidden files"}]}]';
    const parsed = parseDeckResponse(withBackticks, withBackticks, 0);
    expect(parsed[0].cards[0].a).toBe('Run `ls -la` to see hidden files');
  });

  it('emits a structured warning when trailing prose is stripped (model-drift signal)', () => {
    const warnSpy = vi
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    try {
      const cleaned = `${deckJson}\n\nI've created flashcards for all key concepts.`;
      parseDeckResponse(cleaned, cleaned, 7);
      expect(warnSpy).toHaveBeenCalledWith(
        '[Claude] Trailing prose stripped',
        expect.objectContaining({
          chunkIndex: 7,
          strippedBytes: expect.any(Number),
        })
      );
      const callArg = warnSpy.mock.calls.find(
        ([msg]) => msg === '[Claude] Trailing prose stripped'
      )![1] as { strippedBytes: number };
      expect(callArg.strippedBytes).toBeGreaterThan(0);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('does not warn about trailing prose when JSON parses cleanly with no trailing content', () => {
    const warnSpy = vi
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    try {
      parseDeckResponse(deckJson, deckJson, 0);
      expect(warnSpy).not.toHaveBeenCalledWith(
        '[Claude] Trailing prose stripped',
        expect.anything()
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('recovers a fenced response with ```json prefix (prod fence failure pattern)', () => {
    const fenced = '```json\n' + deckJson + '\n```';
    const cleaned = fenced.replace(/^```json\n?|^```\n?|```\s*$/gm, '').trim();
    expect(parseDeckResponse(cleaned, fenced, 0)).toEqual(deck);
  });

  it('recovers a fenced response with leading prose before the opening fence', () => {
    const withProse =
      'Here are your flashcards:\n\n```json\n' + deckJson + '\n```';
    const cleaned = withProse
      .replace(/^```json\n?|^```\n?|```\s*$/gm, '')
      .trim();
    expect(parseDeckResponse(cleaned, withProse, 0)).toEqual(deck);
  });

  it('recovers a fenced response with trailing prose after the closing fence', () => {
    const withTrailing =
      '```json\n' + deckJson + '\n```\n\nI hope these are helpful.';
    const cleaned = withTrailing
      .replace(/^```json\n?|^```\n?|```\s*$/gm, '')
      .trim();
    expect(parseDeckResponse(cleaned, withTrailing, 0)).toEqual(deck);
  });

  it('preserves backticks inside a card answer field after fence stripping', () => {
    const cardWithBacktick =
      '[{"deck":"Shell","cards":[{"q":"List files","a":"Run `ls -la` to see all files"}]}]';
    const fenced = '```json\n' + cardWithBacktick + '\n```';
    const cleaned = fenced.replace(/^```json\n?|^```\n?|```\s*$/gm, '').trim();
    const parsed = parseDeckResponse(cleaned, fenced, 0);
    expect(parsed[0].cards[0].a).toBe('Run `ls -la` to see all files');
  });

  it('throws the actionable large-section error when a chunk cannot be parsed or repaired', () => {
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      expect(() =>
        parseDeckResponse('no json here at all', 'no json here at all', 0)
      ).toThrow(
        expect.objectContaining({
          message: LARGE_SECTION_USER_MESSAGE,
          name: 'ClaudeLargeSectionError',
        })
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('throws ClaudeParseError with message "claude_parse_failed" for valid JSON that is not a deck array', () => {
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      expect(() =>
        parseDeckResponse('{"not":"an array"}', '{"not":"an array"}', 0)
      ).toThrow(
        expect.objectContaining({
          message: 'claude_parse_failed',
          name: 'ClaudeParseError',
        })
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('thrown error message does not contain any substring of the input payload', () => {
    const payload =
      '[{"deck":"Secret","cards":[{"q":"sensitive question","a":"sensitive answer"}';
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      let caughtMessage = '';
      try {
        parseDeckResponse(payload, payload, 0);
      } catch (e) {
        caughtMessage = e instanceof Error ? e.message : String(e);
      }
      expect(caughtMessage).not.toContain('[{');
      expect(caughtMessage).not.toContain('```');
      expect(caughtMessage).not.toContain('Secret');
      expect(caughtMessage).not.toContain('sensitive');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('emits a redacted payload-shape summary (no raw content in that line) on parse failure', () => {
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      try {
        parseDeckResponse('not valid json at all', 'not valid json at all', 3);
      } catch {
        // expected
      }
      const summary = errorSpy.mock.calls.find(
        ([msg]) => msg === '[Claude] Failed to parse response as JSON'
      );
      expect(summary).toBeDefined();
      const loggedObj = summary![1] as Record<string, unknown>;
      expect(loggedObj).toMatchObject({
        chunkIndex: 3,
        raw: { length: expect.any(Number), sha256_prefix: expect.any(String) },
        cleaned: {
          length: expect.any(Number),
          sha256_prefix: expect.any(String),
        },
        toParse: {
          length: expect.any(Number),
          sha256_prefix: expect.any(String),
        },
      });
      const rawVal = loggedObj.raw as Record<string, unknown>;
      expect(typeof rawVal.raw).toBe('undefined');
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('describeRepairFailure', () => {
  it('reports prose that repairs to a non-array value', () => {
    expect(describeRepairFailure('I need to see the actual content')).toBe(
      'not-array'
    );
  });

  it('reports a repaired structure that yields no usable card', () => {
    expect(describeRepairFailure('[{"deck":"D","cards":[]}]')).toBe(
      'no-usable-card'
    );
  });

  it('reports recoverable input as recoverable', () => {
    const truncated =
      '[{"deck":"D","cards":[{"q":"Q1","a":"A1","tags":["x"]},{"q":"Q2","a":"part';
    expect(describeRepairFailure(truncated)).toBe('recoverable');
  });
});

const FIXTURES_DIR = path.join(__dirname, '__fixtures__');

function loadFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf-8');
}

function applyFenceStrip(raw: string): string {
  return raw.replace(/^```json\n?|^```\n?|```\s*$/gm, '').trim();
}

describe('parseDeckResponse — prod fixture recovery', () => {
  it.each([
    'failure-1.txt',
    'failure-2.txt',
    'failure-3.txt',
    'failure-4.txt',
    'failure-5.txt',
  ])('fixture %s parses to a non-empty deck array', (fixtureName) => {
    const raw = loadFixture(fixtureName);
    const cleaned = applyFenceStrip(raw);
    const result = parseDeckResponse(cleaned, raw, 0);
    expect(Array.isArray(result)).toBe(true);
    expect(result.length).toBeGreaterThan(0);
    expect(result[0].cards.length).toBeGreaterThan(0);
  });
});

describe('rewriteAudioAnchors', () => {
  it('replaces an mp3 anchor with a [sound:] token and lists the filename', () => {
    const { back, audioFilenames } = rewriteAudioAnchors(
      '<p>Listen: <a href="pronunciation.mp3">play</a></p>'
    );
    expect(audioFilenames).toEqual(['pronunciation.mp3']);
    expect(back).toContain('[sound:pronunciation.mp3]');
    expect(back).not.toContain('<a href');
  });

  it('strips the wrapping <figure> when present', () => {
    const { back } = rewriteAudioAnchors(
      '<figure><a href="word.ogg">🔊</a><figcaption>word</figcaption></figure>'
    );
    expect(back).not.toContain('<figure');
    expect(back).not.toContain('<a');
    expect(back).toContain('[sound:word.ogg]');
  });

  it('deduplicates if the same file is referenced twice on one card', () => {
    const { audioFilenames, back } = rewriteAudioAnchors(
      '<a href="a.mp3">x</a><a href="a.mp3">y</a>'
    );
    expect(audioFilenames).toEqual(['a.mp3']);
    expect(back.match(/\[sound:a\.mp3\]/g)).toHaveLength(1);
  });

  it('leaves http(s) audio links alone', () => {
    const input = '<a href="https://example.com/hello.mp3">play</a>';
    const { back, audioFilenames } = rewriteAudioAnchors(input);
    expect(audioFilenames).toEqual([]);
    expect(back).toContain(input);
  });

  it('decodes URL-encoded filenames before emitting the sound token', () => {
    const { back, audioFilenames } = rewriteAudioAnchors(
      '<a href="my%20word.m4a">play</a>'
    );
    expect(audioFilenames).toEqual(['my word.m4a']);
    expect(back).toContain('[sound:my word.m4a]');
  });

  it('supports ogg, wav, flac, m4a, aac, opus', () => {
    const exts = ['ogg', 'wav', 'flac', 'm4a', 'aac', 'opus'];
    for (const ext of exts) {
      const { audioFilenames } = rewriteAudioAnchors(
        `<a href="clip.${ext}">x</a>`
      );
      expect(audioFilenames).toEqual([`clip.${ext}`]);
    }
  });

  it('replaces a webm audio anchor with a [sound:] token', () => {
    const { back, audioFilenames } = rewriteAudioAnchors(
      '<a href="browser-recording.webm">play</a>'
    );
    expect(audioFilenames).toEqual(['browser-recording.webm']);
    expect(back).toContain('[sound:browser-recording.webm]');
  });

  it('does nothing when the card has no audio links', () => {
    const input = '<p>No audio here</p><img src="x.png"/>';
    const { back, audioFilenames } = rewriteAudioAnchors(input);
    expect(audioFilenames).toEqual([]);
    expect(back).toBe(input);
  });
});

describe('normalizeTag', () => {
  it('lowercases an uppercase tag', () => {
    expect(normalizeTag('Enzymes')).toBe('enzymes');
  });

  it('replaces spaces with underscores', () => {
    expect(normalizeTag('michaelis menten')).toBe('michaelis_menten');
  });

  it('strips characters outside [a-z0-9_]', () => {
    expect(normalizeTag('cell-biology!')).toBe('cellbiology');
  });

  it('caps the tag at 32 characters', () => {
    const long = 'a'.repeat(40);
    expect(normalizeTag(long)).toHaveLength(32);
  });

  it('converts a mixed-case tag with spaces into normalized form', () => {
    expect(normalizeTag('Michaelis Menten Kinetics')).toBe(
      'michaelis_menten_kinetics'
    );
  });

  it('returns an empty string for a tag that is all punctuation', () => {
    expect(normalizeTag('!!!')).toBe('');
  });
});

describe('parseDeckResponse — tags', () => {
  it('carries tags from a Claude response through to the parsed deck', () => {
    const raw = JSON.stringify([
      {
        deck: 'Biochemistry',
        cards: [
          {
            q: 'What is an enzyme?',
            a: 'A biological catalyst',
            tags: ['enzymes', 'kinetics'],
          },
          { q: 'What is ATP?', a: 'Adenosine triphosphate' },
        ],
      },
    ]);
    const parsed = parseDeckResponse(raw, raw, 0);
    expect(parsed[0].cards[0].tags).toEqual(['enzymes', 'kinetics']);
    expect(parsed[0].cards[1].tags).toBeUndefined();
  });
});

describe('EMPTY_CONTENT_USER_MESSAGE', () => {
  it('is friendly and free of technical jargon', () => {
    expect(EMPTY_CONTENT_USER_MESSAGE).toMatch(/^The AI /);
    expect(EMPTY_CONTENT_USER_MESSAGE.toLowerCase()).not.toMatch(
      /html|<div|dom|dynamic content injection/
    );
    expect(EMPTY_CONTENT_USER_MESSAGE.toLowerCase()).toContain('notion page');
    expect(EMPTY_CONTENT_USER_MESSAGE.toLowerCase()).toMatch(
      /empty|layout element/
    );
  });
});

describe('LARGE_SECTION_USER_MESSAGE', () => {
  it('tells the user what happened and what to do next, without jargon', () => {
    expect(LARGE_SECTION_USER_MESSAGE.toLowerCase()).toContain('smaller');
    expect(LARGE_SECTION_USER_MESSAGE.toLowerCase()).toContain('split');
    expect(LARGE_SECTION_USER_MESSAGE.toLowerCase()).not.toMatch(
      /json|jsonrepair|parse|token|chunk/
    );
    expect(LARGE_SECTION_USER_MESSAGE).not.toBe('claude_parse_failed');
  });
});

describe('prepareDocument image-only check', () => {
  it('detects HTML whose only content is images', () => {
    const html = '<div><img src="a.png"><img src="b.png"></div>';
    expect(prepareDocument(html).imageOnly).toBe(true);
  });

  it('detects images wrapped in figures with empty captions', () => {
    const html =
      '<figure><img src="screenshot.png"><figcaption>   </figcaption></figure>';
    expect(prepareDocument(html).imageOnly).toBe(true);
  });

  it('returns false when meaningful text accompanies the images', () => {
    const html =
      '<h1>Photosynthesis</h1><p>Plants convert light into energy.</p><img src="diagram.png">';
    expect(prepareDocument(html).imageOnly).toBe(false);
  });

  it('returns false for text-only HTML with no images', () => {
    const html = '<p>Just some notes with no pictures at all.</p>';
    expect(prepareDocument(html).imageOnly).toBe(false);
  });

  it('returns false for empty HTML with no images', () => {
    expect(prepareDocument('<div></div>').imageOnly).toBe(false);
  });
});

describe('IMAGE_ONLY_USER_MESSAGE', () => {
  it('says what happened and what to do, free of jargon', () => {
    expect(IMAGE_ONLY_USER_MESSAGE.toLowerCase()).toContain('image');
    expect(IMAGE_ONLY_USER_MESSAGE.toLowerCase()).toContain('text');
    expect(IMAGE_ONLY_USER_MESSAGE.toLowerCase()).not.toMatch(
      /<img|html|dom|parse/
    );
  });
});

describe('generateDeckInfo — image-only input', () => {
  const imageOnlyHtml =
    '<html><body><div><img src="a.png"><img src="b.png"></div></body></html>';
  const textHtml =
    '<html><body><h1>Cells</h1><p>The cell is the basic unit of life.</p><img src="c.png"></body></html>';

  beforeEach(() => {
    vi.clearAllMocks();
    mockStreamFn.mockReturnValue(mockStream);
    mockStream.on.mockReturnThis();
    mockStream.finalMessage.mockResolvedValue(fakeResponse());
  });

  it('rejects with the friendly message and never calls Claude', async () => {
    await expect(generateDeckInfo(imageOnlyHtml, [])).rejects.toBeInstanceOf(
      ImageOnlyContentError
    );
    expect(mockStreamFn).not.toHaveBeenCalled();
  });

  it('carries the user-facing message on the error', async () => {
    await expect(generateDeckInfo(imageOnlyHtml, [])).rejects.toThrow(
      IMAGE_ONLY_USER_MESSAGE
    );
  });

  it('proceeds normally when text accompanies images', async () => {
    const result = await generateDeckInfo(textHtml, []);
    expect(result.length).toBeGreaterThan(0);
    expect(mockStreamFn).toHaveBeenCalled();
  });
});

describe('generateDeckInfo — PDF image fallback', () => {
  let baseDir: string;
  const fallbackHtml =
    '<html><body><details><summary><img src="page-1.png"/></summary></details></body></html>';

  beforeEach(() => {
    vi.clearAllMocks();
    mockStreamFn.mockReturnValue(mockStream);
    mockStream.on.mockReturnThis();
    mockStream.finalMessage.mockResolvedValue(fakeResponse());
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdi-pdfimg-'));
    fs.writeFileSync(path.join(baseDir, 'page-1.png'), Buffer.from('pngbytes'));
  });

  afterEach(() => {
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  it('routes page images to Claude vision instead of throwing ImageOnlyContentError', async () => {
    const result = await generateDeckInfo(
      fallbackHtml,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { pdfImageFallback: { mediaBaseDir: baseDir } }
    );

    expect(result.length).toBeGreaterThan(0);
    expect(mockStreamFn).toHaveBeenCalledTimes(1);
    const sentContent = mockStreamFn.mock.calls[0][0].messages[0].content;
    expect(sentContent[0]).toMatchObject({
      type: 'image',
      source: {
        type: 'base64',
        data: Buffer.from('pngbytes').toString('base64'),
      },
    });
    expect(mockCreateFn).not.toHaveBeenCalled();
  });

  it('still rejects a genuine image-only upload when no fallback flag is set', async () => {
    await expect(generateDeckInfo(fallbackHtml, [])).rejects.toBeInstanceOf(
      ImageOnlyContentError
    );
    expect(mockCreateFn).not.toHaveBeenCalled();
  });
});

describe('generateDeckInfo — transient chunk retry', () => {
  const textHtml =
    '<html><body><h1>Cells</h1><p>The cell is the basic unit of life.</p></body></html>';

  beforeEach(() => {
    vi.clearAllMocks();
    mockStreamFn.mockReturnValue(mockStream);
    mockStream.on.mockReturnThis();
  });

  it('re-issues the stream once when a chunk drops mid-flight, then succeeds', async () => {
    mockStream.finalMessage
      .mockRejectedValueOnce(
        new APIConnectionError({ message: 'socket hang up' })
      )
      .mockResolvedValueOnce(fakeResponse());

    const result = await generateDeckInfo(textHtml, []);

    expect(result.length).toBeGreaterThan(0);
    expect(mockStream.finalMessage).toHaveBeenCalledTimes(2);
  });

  it('does not retry a non-transient error and surfaces it', async () => {
    mockStream.finalMessage.mockRejectedValue(new Error('boom'));

    await expect(generateDeckInfo(textHtml, [])).rejects.toThrow('boom');
    expect(mockStream.finalMessage).toHaveBeenCalledTimes(1);
  });

  it('asks for low effort on the re-issued stream as on the first', async () => {
    mockStream.finalMessage
      .mockRejectedValueOnce(
        new APIConnectionError({ message: 'socket hang up' })
      )
      .mockResolvedValueOnce(fakeResponse());

    await generateDeckInfo(textHtml, []);

    expect(
      mockStreamFn.mock.calls.map(([params]) => params.output_config)
    ).toEqual([{ effort: 'low' }, { effort: 'low' }]);
  });
});

describe('SYSTEM_PROMPT — Anki math conventions', () => {
  it('specifies \\(...\\) for inline math', () => {
    expect(SYSTEM_PROMPT).toContain('\\(...\\)');
  });

  it('specifies \\[...\\] for display math', () => {
    expect(SYSTEM_PROMPT).toContain('\\[...\\]');
  });

  it('forbids $...$ inline delimiter', () => {
    expect(SYSTEM_PROMPT).toMatch(/NEVER\s+\$\.\.\.\$/);
  });

  it('forbids $$...$$ display delimiter', () => {
    expect(SYSTEM_PROMPT).toMatch(/NEVER\s+\$\$\.\.\.\$\$/);
  });

  it('includes a chemistry example using \\ce{}', () => {
    expect(SYSTEM_PROMPT).toContain('\\ce{');
  });
});

describe('buildFieldMappingPromptFragment', () => {
  it('returns empty string when fieldMapping is undefined', () => {
    expect(buildFieldMappingPromptFragment(undefined)).toBe('');
  });

  it('returns empty string when fields array is empty', () => {
    expect(
      buildFieldMappingPromptFragment({ templateName: 'n2a-basic', fields: [] })
    ).toBe('');
  });

  it('includes each field name and instruction', () => {
    const fragment = buildFieldMappingPromptFragment({
      templateName: 'n2a-basic',
      fields: [
        { name: 'Front', instruction: 'The question or term' },
        { name: 'Back', instruction: 'The answer or definition' },
      ],
    });
    expect(fragment).toContain('Front');
    expect(fragment).toContain('The question or term');
    expect(fragment).toContain('Back');
    expect(fragment).toContain('The answer or definition');
  });

  it('includes the template name', () => {
    const fragment = buildFieldMappingPromptFragment({
      templateName: 'n2a-cloze',
      fields: [{ name: 'Text', instruction: 'Cloze sentence' }],
    });
    expect(fragment).toContain('n2a-cloze');
  });
});

describe('buildUserMessage — field mapping', () => {
  const content = '<p>Test</p>';
  const noMedia: string[] = [];

  it('appends field mapping section when fieldMapping is provided', () => {
    const msg = buildUserMessage(content, noMedia, undefined, '', undefined, {
      templateName: 'n2a-basic',
      fields: [
        { name: 'Front', instruction: 'The question or term' },
        { name: 'Back', instruction: 'The answer or definition' },
      ],
    });
    expect(msg).toContain('Field mapping');
    expect(msg).toContain('Front');
    expect(msg).toContain('Back');
  });

  it('omits field mapping section when fieldMapping is undefined', () => {
    const msg = buildUserMessage(
      content,
      noMedia,
      undefined,
      '',
      undefined,
      undefined
    );
    expect(msg).not.toContain('Field mapping');
  });

  it('places field mapping after additional instructions when both are present', () => {
    const msg = buildUserMessage(
      content,
      noMedia,
      'Custom rule.',
      '',
      undefined,
      {
        templateName: 'n2a-basic',
        fields: [
          { name: 'Front', instruction: 'term' },
          { name: 'Back', instruction: 'def' },
        ],
      }
    );
    const instrIdx = msg.indexOf('Additional instructions:');
    const mappingIdx = msg.indexOf('Field mapping');
    expect(instrIdx).toBeGreaterThan(-1);
    expect(mappingIdx).toBeGreaterThan(instrIdx);
  });
});

describe('buildUserMessage — card size suffix', () => {
  const content = '<p>Test</p>';
  const noMedia: string[] = [];

  it('appends short size instruction when cardSize is short', () => {
    const msg = buildUserMessage(content, noMedia, undefined, '', 'short');
    expect(msg).toContain('1 fact per card');
    expect(msg).toContain('80 characters');
  });

  it('appends medium size instruction when cardSize is medium', () => {
    const msg = buildUserMessage(content, noMedia, undefined, '', 'medium');
    expect(msg).toContain('1-2 facts per card');
    expect(msg).toContain('160 characters');
  });

  it('appends detailed size instruction when cardSize is detailed', () => {
    const msg = buildUserMessage(content, noMedia, undefined, '', 'detailed');
    expect(msg).toContain('3-4 facts per card');
    expect(msg).toContain('320 characters');
  });

  it('omits size section when cardSize is undefined', () => {
    const msg = buildUserMessage(content, noMedia, undefined, '', undefined);
    expect(msg).not.toContain('Card size:');
  });

  it('includes size section after additional instructions', () => {
    const msg = buildUserMessage(content, noMedia, 'Extra rule.', '', 'short');
    const instrIdx = msg.indexOf('Additional instructions:');
    const sizeIdx = msg.indexOf('Card size:');
    expect(instrIdx).toBeGreaterThan(-1);
    expect(sizeIdx).toBeGreaterThan(instrIdx);
  });
});

function truncatedResponse() {
  return {
    content: [{ type: 'text', text: FAKE_DECK_JSON.slice(0, 20) }],
    stop_reason: 'max_tokens',
    usage: { input_tokens: 100, output_tokens: 50 },
  };
}

function salvageableTruncatedResponse() {
  return {
    content: [
      {
        type: 'text',
        text:
          '[{"deck":"Anatomy","cards":[' +
          '{"q":"SALVAGE-Q1","a":"A1"},' +
          '{"q":"SALVAGE-Q2","a":"A2"},' +
          '{"q":"SALVAGE-Q3","a":"partial answer that got cut o',
      },
    ],
    stop_reason: 'max_tokens',
    usage: { input_tokens: 100, output_tokens: 900 },
  };
}

describe('generateDeckInfo — partial chunk success (default)', () => {
  const htmlTwoChunks = '<p>' + 'x'.repeat(CHUNK_SIZE - 10) + '</p><p>y</p>';

  beforeEach(() => {
    vi.clearAllMocks();
    mockStreamFn.mockReturnValue(mockStream);
    mockStream.on.mockReturnThis();
  });

  it('one chunk fails to parse → call resolves with the succeeded chunks and logs the failure', async () => {
    mockStream.finalMessage
      .mockResolvedValueOnce(fakeResponse())
      .mockRejectedValueOnce(new Error('chunk 1 parse error'));

    const infoSpy = vi
      .spyOn(console, 'info')
      .mockImplementation(() => undefined);
    try {
      const result = await generateDeckInfo(htmlTwoChunks, []);
      expect(result.length).toBeGreaterThan(0);
      expect(result[0].cards.length).toBeGreaterThan(0);
      expect(infoSpy).toHaveBeenCalledWith(
        '[Claude] Some chunks failed; continuing with the rest',
        expect.objectContaining({ ok: 1, total: 2 })
      );
      const callArg = infoSpy.mock.calls.find(
        ([msg]) =>
          msg === '[Claude] Some chunks failed; continuing with the rest'
      )![1] as { failures: Array<{ chunkIndex: number; reason: string }> };
      expect(callArg.failures).toHaveLength(1);
      expect(callArg.failures[0].reason).toBe('chunk 1 parse error');
    } finally {
      infoSpy.mockRestore();
    }
  });

  const unreadableJson = {
    content: [{ type: 'text', text: '[{"deck":"Bio","cards":[{"q":"What is' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 100, output_tokens: 50 },
  };

  it('names a too-large file on the plain error when every chunk answers with JSON that cannot be read', async () => {
    mockStream.finalMessage.mockResolvedValue(unreadableJson);
    const quiet = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    try {
      const caught = await generateDeckInfo(htmlTwoChunks, []).catch(
        (err: unknown) => err
      );

      expect(caught).not.toBeInstanceOf(ClaudeLargeSectionError);
      expect((caught as Error).message).toBe(LARGE_SECTION_USER_MESSAGE);
      expect(caught).toMatchObject({ chunkFileFailure: 'too_large' });
    } finally {
      quiet.mockRestore();
      info.mockRestore();
    }
  });

  it('does not name the file when another chunk failed for a moment', async () => {
    mockStream.finalMessage
      .mockResolvedValueOnce(unreadableJson)
      .mockRejectedValueOnce(new Error('overloaded'));
    const quiet = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    try {
      const caught = await generateDeckInfo(htmlTwoChunks, []).catch(
        (err: unknown) => err
      );

      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toBe(LARGE_SECTION_USER_MESSAGE);
      expect(caught).not.toHaveProperty('chunkFileFailure');
    } finally {
      quiet.mockRestore();
      info.mockRestore();
    }
  });

  it('all chunks fail → call rejects with the first failure reason', async () => {
    mockStream.finalMessage
      .mockRejectedValueOnce(new Error('chunk 0 failed'))
      .mockRejectedValueOnce(new Error('chunk 1 failed'));

    await expect(generateDeckInfo(htmlTwoChunks, [])).rejects.toThrow(
      'chunk 0 failed'
    );
  });
});

function emptyDeckResponse() {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify([{ deck: 'Test Deck', cards: [] }]),
      },
    ],
    stop_reason: 'end_turn',
    usage: { input_tokens: 100, output_tokens: 5 },
  };
}

function refusedResponse() {
  return {
    content: [],
    stop_reason: 'refusal',
    usage: { input_tokens: 51, output_tokens: 0 },
  };
}

describe('generateDeckInfo — Claude declines a chunk', () => {
  const htmlOneChunk =
    '<html><body><h1>Cells</h1><p>The cell is the basic unit of life.</p></body></html>';
  const htmlTwoChunks = '<p>' + 'x'.repeat(CHUNK_SIZE - 10) + '</p><p>y</p>';

  beforeEach(() => {
    vi.clearAllMocks();
    mockStreamFn.mockReturnValue(mockStream);
    mockStream.on.mockReturnThis();
  });

  it('rejects with the refusal copy instead of the large-section copy', async () => {
    mockStream.finalMessage.mockResolvedValue(refusedResponse());
    const warnSpy = vi
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    try {
      const caught = await generateDeckInfo(htmlOneChunk, []).catch(
        (err: unknown) => err
      );
      expect(caught).toBeInstanceOf(ClaudeRefusalError);
      expect((caught as Error).message).toBe(CLAUDE_REFUSAL_USER_MESSAGE);
      expect(warnSpy).toHaveBeenCalledWith(
        '[Claude] Claude declined the chunk',
        expect.objectContaining({ chunkIndex: 0, totalChunks: 1 })
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('does not send a declined chunk again', async () => {
    mockStream.finalMessage.mockResolvedValue(refusedResponse());

    await expect(generateDeckInfo(htmlOneChunk, [])).rejects.toThrow(
      CLAUDE_REFUSAL_USER_MESSAGE
    );
    expect(mockStream.finalMessage).toHaveBeenCalledTimes(1);
  });

  it('keeps the refusal error by name when every chunk is declined', async () => {
    mockStream.finalMessage.mockResolvedValue(refusedResponse());

    const caught = await generateDeckInfo(htmlTwoChunks, []).catch(
      (err: unknown) => err
    );

    expect(caught).toBeInstanceOf(ClaudeRefusalError);
    expect((caught as Error).name).toBe('ClaudeRefusalError');
  });

  it('keeps the refusal when a truncated chunk is split and both halves are declined', async () => {
    const htmlSplittable =
      '<details>' +
      'x'.repeat(QUARTER_CHUNK) +
      '</details><details>' +
      'y'.repeat(QUARTER_CHUNK) +
      '</details>';
    mockStream.finalMessage
      .mockResolvedValueOnce(truncatedResponse())
      .mockResolvedValue(refusedResponse());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const caught = await generateDeckInfo(htmlSplittable, []).catch(
        (err: unknown) => err
      );

      expect(mockStream.finalMessage).toHaveBeenCalledTimes(3);
      expect(caught).toBeInstanceOf(ClaudeRefusalError);
    } finally {
      warn.mockRestore();
    }
  });

  it('rejects with the refusal copy on the heading-driven card style', async () => {
    mockStream.finalMessage.mockResolvedValue(refusedResponse());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      const caught = await generateDeckInfo(
        '<h1>Cells</h1><p>The cell is the basic unit of life.</p>' +
          '<h1>Tissues</h1><p>Tissues are groups of similar cells.</p>',
        [],
        undefined,
        undefined,
        'heading-driven'
      ).catch((err: unknown) => err);

      expect(
        log.mock.calls.some(([msg]) => msg === '[Claude] heading-driven chunks')
      ).toBe(true);
      expect(caught).toBeInstanceOf(ClaudeRefusalError);
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });

  it('keeps the cards Claude wrote before it declined partway through', async () => {
    mockStream.finalMessage.mockResolvedValue({
      ...salvageableTruncatedResponse(),
      stop_reason: 'refusal',
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    try {
      const result = await generateDeckInfo(htmlOneChunk, []);

      expect(result[0].cards.map((card) => card.name)).toEqual(
        expect.arrayContaining(['SALVAGE-Q1', 'SALVAGE-Q2'])
      );
      expect(warn).toHaveBeenCalledWith(
        '[Claude] Claude declined the chunk',
        expect.objectContaining({ chunkIndex: 0 })
      );
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });

  it('answers with the refusal copy when the text before a refusal holds no cards', async () => {
    mockStream.finalMessage.mockResolvedValue({
      content: [{ type: 'text', text: "I can't help make cards from this." }],
      stop_reason: 'refusal',
      usage: { input_tokens: 51, output_tokens: 9 },
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    try {
      const caught = await generateDeckInfo(htmlOneChunk, []).catch(
        (err: unknown) => err
      );

      expect(caught).toBeInstanceOf(ClaudeRefusalError);
      expect(warn).toHaveBeenCalledWith(
        '[Claude] Claude declined the chunk',
        expect.objectContaining({ salvagedCards: 0 })
      );
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });

  it('rejects with the refusal copy on the heading-driven style with comprehensive on', async () => {
    mockStream.finalMessage.mockResolvedValue(refusedResponse());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      const caught = await generateDeckInfo(
        '<h1>Cells</h1><p>The cell is the basic unit of life.</p>' +
          '<h1>Tissues</h1><p>Tissues are groups of similar cells.</p>',
        [],
        undefined,
        undefined,
        'heading-driven',
        undefined,
        undefined,
        { isPaying: true, userId: 42, comprehensive: true }
      ).catch((err: unknown) => err);

      expect(
        log.mock.calls.some(([msg]) => msg === '[Claude] heading-driven chunks')
      ).toBe(true);
      expect(caught).toBeInstanceOf(ClaudeRefusalError);
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });

  it.each([
    ['default', undefined],
    ['comprehensive', { isPaying: true, userId: 42, comprehensive: true }],
  ])(
    'answers a credit stop beside a declined chunk as the stop (%s)',
    async (_path, options) => {
      mockStream.finalMessage
        .mockResolvedValueOnce(refusedResponse())
        .mockRejectedValueOnce(new AiCreditsExhaustedError());
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const info = vi
        .spyOn(console, 'info')
        .mockImplementation(() => undefined);

      try {
        const caught = await generateDeckInfo(
          htmlTwoChunks,
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          options
        ).catch((err: unknown) => err);

        expect(caught).toBeInstanceOf(AiCreditsTrippedWithSalvage);
        expect(caught).not.toBeInstanceOf(ClaudeRefusalError);
      } finally {
        warn.mockRestore();
        info.mockRestore();
      }
    }
  );

  it('answers with the refusal when the chunk Claude answered holds no cards', async () => {
    mockStream.finalMessage
      .mockResolvedValueOnce(emptyDeckResponse())
      .mockResolvedValueOnce(refusedResponse());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const caught = await generateDeckInfo(htmlTwoChunks, []).catch(
        (err: unknown) => err
      );

      expect(caught).toBeInstanceOf(ClaudeRefusalError);
    } finally {
      warn.mockRestore();
    }
  });

  it('answers with the passing failure, not the refusal, when another chunk failed for a moment', async () => {
    mockStream.finalMessage
      .mockRejectedValueOnce(new Error('overloaded'))
      .mockResolvedValueOnce(refusedResponse());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const caught = await generateDeckInfo(htmlTwoChunks, []).catch(
        (err: unknown) => err
      );

      expect(caught).not.toBeInstanceOf(ClaudeRefusalError);
      expect((caught as Error).message).toBe('overloaded');
    } finally {
      warn.mockRestore();
    }
  });

  it('answers with the passing failure when one split half is declined and the other fails for a moment', async () => {
    const htmlSplittable =
      '<details>' +
      'x'.repeat(QUARTER_CHUNK) +
      '</details><details>' +
      'y'.repeat(QUARTER_CHUNK) +
      '</details>';
    mockStream.finalMessage
      .mockResolvedValueOnce(truncatedResponse())
      .mockResolvedValueOnce(refusedResponse())
      .mockRejectedValueOnce(new Error('overloaded'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const caught = await generateDeckInfo(htmlSplittable, []).catch(
        (err: unknown) => err
      );

      expect(caught).not.toBeInstanceOf(ClaudeRefusalError);
      expect((caught as Error).message).toBe('overloaded');
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps the refusal when one split half is declined and the other truncates again', async () => {
    const htmlSplittable =
      '<details>' +
      'x'.repeat(QUARTER_CHUNK) +
      '</details><details>' +
      'y'.repeat(QUARTER_CHUNK) +
      '</details>';
    mockStream.finalMessage
      .mockResolvedValueOnce(truncatedResponse())
      .mockResolvedValueOnce(refusedResponse())
      .mockResolvedValueOnce(truncatedResponse());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    try {
      const caught = await generateDeckInfo(htmlSplittable, []).catch(
        (err: unknown) => err
      );

      expect(caught).toBeInstanceOf(ClaudeRefusalError);
    } finally {
      warn.mockRestore();
      info.mockRestore();
    }
  });

  it('answers with the refusal when one split half is declined and the other holds no cards', async () => {
    const htmlSplittable =
      '<details>' +
      'x'.repeat(QUARTER_CHUNK) +
      '</details><details>' +
      'y'.repeat(QUARTER_CHUNK) +
      '</details>';
    mockStream.finalMessage
      .mockResolvedValueOnce(truncatedResponse())
      .mockResolvedValueOnce(refusedResponse())
      .mockResolvedValueOnce(emptyDeckResponse());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const caught = await generateDeckInfo(htmlSplittable, []).catch(
        (err: unknown) => err
      );

      expect(caught).toBeInstanceOf(ClaudeRefusalError);
    } finally {
      warn.mockRestore();
    }
  });

  it('names the file on the error when one chunk is declined and the other is too large', async () => {
    mockStream.finalMessage
      .mockResolvedValueOnce({
        content: [
          { type: 'text', text: '[{"deck":"Bio","cards":[{"q":"What is' },
        ],
        stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 50 },
      })
      .mockResolvedValueOnce(refusedResponse());
    const quiet = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    try {
      const caught = await generateDeckInfo(htmlTwoChunks, []).catch(
        (err: unknown) => err
      );

      expect(caught).not.toBeInstanceOf(ClaudeRefusalError);
      expect((caught as Error).message).toBe(LARGE_SECTION_USER_MESSAGE);
      expect(caught).toMatchObject({ chunkFileFailure: 'too_large' });
    } finally {
      quiet.mockRestore();
      warn.mockRestore();
      info.mockRestore();
    }
  });

  it('does not name the file when a declined chunk sits beside a passing failure', async () => {
    mockStream.finalMessage
      .mockRejectedValueOnce(new Error('overloaded'))
      .mockResolvedValueOnce(refusedResponse());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    try {
      const caught = await generateDeckInfo(htmlTwoChunks, []).catch(
        (err: unknown) => err
      );

      expect((caught as Error).message).toBe('overloaded');
      expect(caught).not.toHaveProperty('chunkFileFailure');
    } finally {
      warn.mockRestore();
      info.mockRestore();
    }
  });

  it('answers with the refusal on the heading-driven style when the other section holds no cards', async () => {
    mockStream.finalMessage
      .mockResolvedValueOnce(emptyDeckResponse())
      .mockResolvedValueOnce(refusedResponse());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      const caught = await generateDeckInfo(
        '<h1>Cells</h1><p>The cell is the basic unit of life.</p>' +
          '<h1>Tissues</h1><p>Tissues are groups of similar cells.</p>',
        [],
        undefined,
        undefined,
        'heading-driven'
      ).catch((err: unknown) => err);

      expect(
        log.mock.calls.some(([msg]) => msg === '[Claude] heading-driven chunks')
      ).toBe(true);
      expect(caught).toBeInstanceOf(ClaudeRefusalError);
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });

  it('ships the cards from the chunk Claude answered when another is declined', async () => {
    mockStream.finalMessage
      .mockResolvedValueOnce(fakeResponse())
      .mockResolvedValueOnce(refusedResponse());

    const result = await generateDeckInfo(htmlTwoChunks, []);

    expect(result[0].cards).toEqual([
      expect.objectContaining({ name: 'Q1', back: 'A1' }),
    ]);
  });
});

describe('generateDeckInfo — truncated chunk retry', () => {
  const htmlOneChunk =
    '<details>' +
    'x'.repeat(QUARTER_CHUNK) +
    '</details><details>' +
    'y'.repeat(QUARTER_CHUNK) +
    '</details>';

  beforeEach(() => {
    vi.clearAllMocks();
    mockStreamFn.mockReturnValue(mockStream);
    mockStream.on.mockReturnThis();
  });

  it.each(['end_turn', 'max_tokens', 'refusal'])(
    'names stop reason %s when the reply cannot be parsed',
    async (stopReason) => {
      mockStream.finalMessage.mockResolvedValue({
        content: [{ type: 'text', text: 'no json here at all' }],
        stop_reason: stopReason,
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const errorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        await generateDeckInfo(htmlOneChunk, []).catch(() => undefined);
        const summaries = errorSpy.mock.calls.filter(
          ([msg]) => msg === '[Claude] Failed to parse response as JSON'
        );
        expect(summaries[0]?.[1]).toMatchObject({ stopReason });
      } finally {
        errorSpy.mockRestore();
        mockStream.finalMessage.mockReset();
      }
    }
  );

  it('stop_reason max_tokens → splits the chunk in half and retries, then succeeds', async () => {
    mockStream.finalMessage
      .mockResolvedValueOnce(truncatedResponse())
      .mockResolvedValueOnce(fakeResponse())
      .mockResolvedValueOnce(fakeResponse());

    const result = await generateDeckInfo(htmlOneChunk, []);

    expect(mockStream.finalMessage).toHaveBeenCalledTimes(3);
    expect(result.length).toBeGreaterThan(0);
    expect(result[0].cards.length).toBeGreaterThan(0);
  });

  it('one retried half and both its quarters truncate → the half that parsed is kept', async () => {
    mockStream.finalMessage
      .mockResolvedValueOnce(truncatedResponse())
      .mockResolvedValueOnce(fakeResponse())
      .mockResolvedValueOnce(truncatedResponse())
      .mockResolvedValueOnce(truncatedResponse())
      .mockResolvedValueOnce(truncatedResponse());

    const infoSpy = vi
      .spyOn(console, 'info')
      .mockImplementation(() => undefined);
    try {
      const result = await generateDeckInfo(htmlOneChunk, []);
      expect(result[0].cards.length).toBeGreaterThan(0);
    } finally {
      infoSpy.mockRestore();
    }
  });

  it('retried halves and quarters still truncate → chunk is dropped, sibling chunk survives', async () => {
    const htmlTwoChunks =
      '<p>' +
      'a'.repeat(CHUNK_SIZE - 10) +
      '</p>' +
      '<details>' +
      'b'.repeat(QUARTER_CHUNK) +
      '</details><details>' +
      'c'.repeat(QUARTER_CHUNK) +
      '</details>';

    mockStream.finalMessage.mockResolvedValueOnce(fakeResponse());
    for (let call = 0; call < 7; call++) {
      mockStream.finalMessage.mockResolvedValueOnce(truncatedResponse());
    }

    const infoSpy = vi
      .spyOn(console, 'info')
      .mockImplementation(() => undefined);
    try {
      const result = await generateDeckInfo(htmlTwoChunks, []);
      expect(result.length).toBeGreaterThan(0);
      expect(result[0].cards.length).toBeGreaterThan(0);
    } finally {
      infoSpy.mockRestore();
    }
  });

  it('max_tokens with a salvageable partial and every half and quarter truncates → keeps the salvaged cards instead of dropping the chunk', async () => {
    mockStream.finalMessage.mockResolvedValueOnce(
      salvageableTruncatedResponse()
    );
    for (let call = 0; call < 6; call++) {
      mockStream.finalMessage.mockResolvedValueOnce(truncatedResponse());
    }

    const infoSpy = vi
      .spyOn(console, 'info')
      .mockImplementation(() => undefined);
    try {
      const result = await generateDeckInfo(htmlOneChunk, []);
      const fronts = result.flatMap((deck) =>
        deck.cards.map((card) => card.name)
      );
      expect(fronts).toContain('SALVAGE-Q1');
      expect(fronts).toContain('SALVAGE-Q2');
    } finally {
      infoSpy.mockRestore();
    }
  });

  describe('a half that is cut off again', () => {
    const unit = CHUNK_SIZE / 40;
    const blocks: Array<[string, number]> = [
      ['MARKA', 10 * unit],
      ['MARKB', 10 * unit],
      ['MARKC', 12 * unit],
      ['MARKD', 6 * unit],
    ];
    const htmlFourBlocks = blocks
      .map(
        ([marker, size]) =>
          `<details>${marker}${'x'.repeat(size - marker.length)}</details>`
      )
      .join('');

    function deckAnswer(front: string) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify([
              { deck: 'Test Deck', cards: [{ q: front, a: 'A' }] },
            ]),
          },
        ],
        stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 50 },
      };
    }

    function markersIn(params: { messages: unknown }): string {
      const prompt = JSON.stringify(params.messages);
      return blocks
        .map(([marker]) => marker)
        .filter((marker) => prompt.includes(marker))
        .map((marker) => marker.slice(-1))
        .join('');
    }

    function answerBy(
      answers: Record<string, () => unknown>,
      fallback: () => unknown
    ) {
      mockStreamFn.mockImplementation((params: { messages: unknown }) => ({
        on: vi.fn().mockReturnThis(),
        finalMessage: vi
          .fn()
          .mockResolvedValue((answers[markersIn(params)] ?? fallback)()),
      }));
    }

    function frontsOf(result: DeckInfo[]): string[] {
      return result.flatMap((deck) => deck.cards.map((card) => card.name));
    }

    let infoSpy: MockInstance<typeof console.info>;
    beforeEach(() => {
      infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    });
    afterEach(() => {
      infoSpy.mockRestore();
      mockStreamFn.mockReset();
    });

    it('is split again and both quarters are kept instead of its salvage', async () => {
      answerBy(
        {
          ABCD: truncatedResponse,
          AB: () => deckAnswer('from AB'),
          CD: salvageableTruncatedResponse,
          C: () => deckAnswer('from C'),
          D: () => deckAnswer('from D'),
        },
        truncatedResponse
      );

      const result = await generateDeckInfo(htmlFourBlocks, []);

      expect(frontsOf(result).sort()).toEqual(['from AB', 'from C', 'from D']);
    });

    it('is split again on the heading-driven path', async () => {
      answerBy(
        {
          ABCD: truncatedResponse,
          AB: () => deckAnswer('from AB'),
          CD: salvageableTruncatedResponse,
          C: () => deckAnswer('from C'),
          D: () => deckAnswer('from D'),
        },
        truncatedResponse
      );

      const result = await generateDeckInfo(
        `<h1>Cells</h1>${htmlFourBlocks}`,
        [],
        undefined,
        undefined,
        'heading-driven'
      );

      expect(frontsOf(result).sort()).toEqual(['from AB', 'from C', 'from D']);
    });

    it('is split again in comprehensive mode for a paying account', async () => {
      answerBy(
        {
          ABCD: truncatedResponse,
          AB: () => deckAnswer('from AB'),
          CD: salvageableTruncatedResponse,
          C: () => deckAnswer('from C'),
          D: () => deckAnswer('from D'),
        },
        truncatedResponse
      );

      const result = await generateDeckInfo(
        htmlFourBlocks,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { comprehensive: true, isPaying: true }
      );

      expect([...new Set(frontsOf(result))].sort()).toEqual([
        'from AB',
        'from C',
        'from D',
      ]);
    });

    it('keeps its salvage when both of its quarters are cut off with nothing', async () => {
      answerBy(
        {
          ABCD: truncatedResponse,
          AB: () => deckAnswer('from AB'),
          CD: salvageableTruncatedResponse,
        },
        truncatedResponse
      );

      const result = await generateDeckInfo(htmlFourBlocks, []);

      expect(frontsOf(result).sort()).toEqual([
        'SALVAGE-Q1',
        'SALVAGE-Q2',
        'SALVAGE-Q3',
        'from AB',
      ]);
    });

    it('stops at quarters, so a chunk that keeps being cut off costs at most seven calls', async () => {
      answerBy({}, salvageableTruncatedResponse);

      await generateDeckInfo(htmlFourBlocks, []);

      expect(mockStreamFn).toHaveBeenCalledTimes(7);
    });

    it('asks every half and quarter for low effort', async () => {
      answerBy({}, salvageableTruncatedResponse);

      await generateDeckInfo(htmlFourBlocks, []);

      expect(
        mockStreamFn.mock.calls.map(([params]) => params.output_config)
      ).toEqual(Array.from({ length: 7 }, () => ({ effort: 'low' })));
    });

    it('logs the depth of each split so a second split can be counted', async () => {
      answerBy(
        {
          ABCD: truncatedResponse,
          AB: () => deckAnswer('from AB'),
          CD: truncatedResponse,
          C: () => deckAnswer('from C'),
          D: () => deckAnswer('from D'),
        },
        truncatedResponse
      );

      await generateDeckInfo(htmlFourBlocks, []);

      const depths = infoSpy.mock.calls
        .filter(
          ([msg]) => msg === '[Claude] Retrying truncated chunk as halves'
        )
        .map(([, detail]) => (detail as { depth: number }).depth);
      expect(depths).toEqual([1, 2]);
    });
  });

  it('a retried half truncates with a salvageable partial → its cards survive next to the clean half', async () => {
    mockStream.finalMessage
      .mockResolvedValueOnce(truncatedResponse())
      .mockResolvedValueOnce(fakeResponse())
      .mockResolvedValueOnce(salvageableTruncatedResponse());

    const infoSpy = vi
      .spyOn(console, 'info')
      .mockImplementation(() => undefined);
    try {
      const result = await generateDeckInfo(htmlOneChunk, []);
      const fronts = result.flatMap((deck) =>
        deck.cards.map((card) => card.name)
      );
      expect(fronts).toContain('Q1');
      expect(fronts).toContain('SALVAGE-Q1');
    } finally {
      infoSpy.mockRestore();
    }
  });
});

function makeDeck(
  name: string,
  cards: Array<{ name: string; back: string }>
): DeckInfo {
  return {
    name,
    image: '',
    style: null,
    id: 1,
    settings: {},
    cards: cards.map((c) => ({
      name: c.name,
      back: c.back,
      tags: [],
      cloze: false,
      number: 0,
      enableInput: false,
      answer: '',
      media: [],
    })),
  };
}

describe('dedupeIdenticalCards', () => {
  it('removes a card identical in front and back to an earlier card', () => {
    const deck = makeDeck('Biology', [
      { name: 'What is mitosis?', back: 'Cell division' },
      { name: '  What is mitosis?  ', back: 'Cell division' },
    ]);
    const result = dedupeIdenticalCards([deck]);
    expect(result[0].cards).toHaveLength(1);
    expect(result[0].cards[0].back).toBe('Cell division');
  });

  it('keeps two cards that share a front but carry different backs', () => {
    // A table row emitting one card per column: the fronts collide on the
    // row's key term, the backs are the distinct facts. Front-only dedup
    // dropped every column after the first (#3849).
    const deck = makeDeck('Elements', [
      { name: 'Sodium', back: 'Symbol: Na' },
      { name: 'Sodium', back: 'Atomic number: 11' },
      { name: 'Sodium', back: 'Group: 1' },
    ]);
    const result = dedupeIdenticalCards([deck]);
    expect(result[0].cards).toHaveLength(3);
    expect(result[0].cards.map((c) => c.back)).toEqual([
      'Symbol: Na',
      'Atomic number: 11',
      'Group: 1',
    ]);
  });

  it('normalizes by lowercasing before comparing', () => {
    const deck = makeDeck('Biochemistry', [
      { name: 'What is ATP?', back: 'Adenosine triphosphate' },
      { name: 'WHAT IS ATP?', back: 'adenosine triphosphate' },
    ]);
    const result = dedupeIdenticalCards([deck]);
    expect(result[0].cards).toHaveLength(1);
    expect(result[0].cards[0].back).toBe('Adenosine triphosphate');
  });

  it('collapses internal whitespace and markup before comparing', () => {
    const deck = makeDeck('Chemistry', [
      { name: 'What is H2O?', back: 'Water' },
      { name: 'What  is  H2O?', back: '<p>Water</p>' },
    ]);
    const result = dedupeIdenticalCards([deck]);
    expect(result[0].cards).toHaveLength(1);
  });

  it('keeps cards with distinct fronts intact', () => {
    const deck = makeDeck('Physics', [
      { name: 'What is velocity?', back: 'Speed with direction' },
      { name: 'What is acceleration?', back: 'Rate of change of velocity' },
    ]);
    const result = dedupeIdenticalCards([deck]);
    expect(result[0].cards).toHaveLength(2);
  });

  it('dedupes per-deck independently — same card in two different decks is kept in each', () => {
    const deckA = makeDeck('DeckA', [
      { name: 'Shared front', back: 'Same answer' },
    ]);
    const deckB = makeDeck('DeckB', [
      { name: 'Shared front', back: 'Same answer' },
    ]);
    const result = dedupeIdenticalCards([deckA, deckB]);
    expect(result).toHaveLength(2);
    expect(result[0].cards).toHaveLength(1);
    expect(result[1].cards).toHaveLength(1);
  });

  it('handles an empty deck without throwing', () => {
    const deck = makeDeck('Empty', []);
    const result = dedupeIdenticalCards([deck]);
    expect(result[0].cards).toHaveLength(0);
  });

  it('logs the number of removed duplicates when dedup occurs', () => {
    const warnSpy = vi
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    try {
      const deck = makeDeck('Bio', [
        { name: 'What is a cell?', back: 'Basic unit of life' },
        { name: 'What is a cell?', back: 'Basic unit of life' },
      ]);
      dedupeIdenticalCards([deck]);
      expect(warnSpy).toHaveBeenCalledWith('[Claude] dedupeIdenticalCards', {
        removed: 1,
      });
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('collectExistingFronts', () => {
  it('flattens every card front across decks in order', () => {
    const fronts = collectExistingFronts([
      makeDeck('A', [
        { name: 'Front 1', back: 'B1' },
        { name: 'Front 2', back: 'B2' },
      ]),
      makeDeck('B', [{ name: 'Front 3', back: 'B3' }]),
    ]);
    expect(fronts).toEqual(['Front 1', 'Front 2', 'Front 3']);
  });
});

describe('buildTopUpInstruction', () => {
  it('lists the existing fronts under a do-not-repeat directive', () => {
    const instruction = buildTopUpInstruction(
      ['Mitochondria role', 'Ribosome role'],
      'medium'
    );
    expect(instruction).toContain('Do NOT repeat any of these fronts');
    expect(instruction).toContain('- Mitochondria role');
    expect(instruction).toContain('- Ribosome role');
    expect(instruction).toContain('Return only net-new cards');
  });

  it('caps the listed fronts at 80 but samples across the whole accumulated list', () => {
    const fronts = Array.from({ length: 200 }, (_, i) => `Front ${i}`);
    const instruction = buildTopUpInstruction(fronts, 'medium');
    const listed = instruction
      .split('\n')
      .filter((line) => line.startsWith('- Front '));
    expect(listed).toHaveLength(80);
    // Every earlier file is represented: fronts from both the early and late
    // ranges appear, not just the first 80.
    expect(instruction).toContain('- Front 0');
    expect(instruction).toContain('- Front 197');
    expect(instruction).not.toContain('- Front 79\n- Front 80');
  });
});

describe('sampleEvenly', () => {
  it('returns the list unchanged when at or under the cap', () => {
    expect(sampleEvenly([1, 2, 3], 5)).toEqual([1, 2, 3]);
  });

  it('spreads the sample deterministically across the whole list', () => {
    const items = Array.from({ length: 10 }, (_, i) => i);
    expect(sampleEvenly(items, 5)).toEqual([0, 2, 4, 6, 8]);
  });
});

describe('cardDedupeKey', () => {
  it('joins normalized front and back with a NUL, not a space', () => {
    expect(cardDedupeKey({ name: 'Front', back: 'Back' })).toBe('front\0back');
  });

  it('keeps a boundary-shifted split distinct (NUL separator)', () => {
    const a = cardDedupeKey({ name: 'Krebs cycle', back: 'produces ATP' });
    const b = cardDedupeKey({ name: 'Krebs', back: 'cycle produces ATP' });
    expect(a).not.toBe(b);
  });
});

describe('cross-file dedup accumulator', () => {
  it('keeps every card of the first file and records its fronts', () => {
    const state = createCrossFileDedupState();
    const kept = absorbFileIntoCrossFileDedup(state, [
      makeDeck('Chapter', [
        { name: 'What is glycolysis?', back: 'Glucose breakdown' },
        { name: 'Where does it occur?', back: 'Cytoplasm' },
      ]),
    ]);
    expect(kept[0].cards).toHaveLength(2);
    expect(state.suppressed).toBe(0);
    expect(state.filesProcessed).toBe(1);
    expect(state.fronts).toEqual([
      'What is glycolysis?',
      'Where does it occur?',
    ]);
  });

  it('suppresses a later file card whose normalized front+back matched an earlier file', () => {
    const state = createCrossFileDedupState();
    absorbFileIntoCrossFileDedup(state, [
      makeDeck('Chapter', [
        { name: 'What is glycolysis?', back: 'Glucose breakdown' },
      ]),
    ]);
    const secondFile = absorbFileIntoCrossFileDedup(state, [
      makeDeck('Transcript', [
        { name: '  WHAT is  glycolysis? ', back: '<p>Glucose breakdown</p>' },
        { name: 'What is the net ATP yield?', back: 'Two ATP' },
      ]),
    ]);
    expect(secondFile[0].cards.map((c) => c.name)).toEqual([
      'What is the net ATP yield?',
    ]);
    expect(state.suppressed).toBe(1);
    expect(state.filesProcessed).toBe(2);
  });

  it('keeps a same-front card from a later file when the back differs', () => {
    const state = createCrossFileDedupState();
    absorbFileIntoCrossFileDedup(state, [
      makeDeck('Chapter', [{ name: 'Sodium', back: 'Symbol: Na' }]),
    ]);
    const secondFile = absorbFileIntoCrossFileDedup(state, [
      makeDeck('Slides', [{ name: 'Sodium', back: 'Atomic number: 11' }]),
    ]);
    expect(secondFile[0].cards).toHaveLength(1);
    expect(state.suppressed).toBe(0);
  });

  it('keeps an identical card repeated across two sub-decks of the SAME file', () => {
    // Review sections legitimately repeat content; dedupeIdenticalCards scopes
    // per-deck, and the first file must convert identically alone or batched.
    const state = createCrossFileDedupState();
    const firstFile = absorbFileIntoCrossFileDedup(state, [
      makeDeck('Chapter 3', [{ name: 'What is osmosis?', back: 'Diffusion' }]),
      makeDeck('Chapter 3 Review', [
        { name: 'What is osmosis?', back: 'Diffusion' },
      ]),
    ]);
    expect(firstFile[0].cards).toHaveLength(1);
    expect(firstFile[1].cards).toHaveLength(1);
    expect(state.suppressed).toBe(0);
  });

  it('suppresses a later file card only after the whole earlier file is absorbed', () => {
    const state = createCrossFileDedupState();
    absorbFileIntoCrossFileDedup(state, [
      makeDeck('A', [{ name: 'What is osmosis?', back: 'Diffusion' }]),
      makeDeck('A Review', [{ name: 'What is osmosis?', back: 'Diffusion' }]),
    ]);
    const secondFile = absorbFileIntoCrossFileDedup(state, [
      makeDeck('B', [{ name: 'What is osmosis?', back: 'Diffusion' }]),
    ]);
    expect(secondFile[0].cards).toHaveLength(0);
    expect(state.suppressed).toBe(1);
  });

  it('does not collide boundary-shifted front/back splits across files (NUL key)', () => {
    const state = createCrossFileDedupState();
    absorbFileIntoCrossFileDedup(state, [
      makeDeck('Chapter', [{ name: 'Krebs cycle', back: 'produces ATP' }]),
    ]);
    const secondFile = absorbFileIntoCrossFileDedup(state, [
      makeDeck('Transcript', [{ name: 'Krebs', back: 'cycle produces ATP' }]),
    ]);
    expect(secondFile[0].cards).toHaveLength(1);
    expect(state.suppressed).toBe(0);
  });
});

describe('cardFingerprint', () => {
  it('is a stable sha256 hex of the normalized front+back key', () => {
    const fp = cardFingerprint({ name: '  WHAT is  X? ', back: '<p>Y</p>' });
    const expected = createHash('sha256')
      .update(cardDedupeKey({ name: 'what is x?', back: 'y' }))
      .digest('hex');
    expect(fp).toBe(expected);
    expect(fp).toHaveLength(64);
  });

  it('collides only for cards whose normalized front AND back match', () => {
    const a = cardFingerprint({ name: 'Krebs cycle', back: 'produces ATP' });
    const b = cardFingerprint({ name: 'Krebs', back: 'cycle produces ATP' });
    expect(a).not.toBe(b);
  });
});

describe('cross-deck dedup (historical seed)', () => {
  const fp = (name: string, back: string) => cardFingerprint({ name, back });

  it('suppresses a card whose fingerprint matches the seeded history', () => {
    const state = createCrossFileDedupState([
      fp('What is glycolysis?', 'Glucose breakdown'),
    ]);
    const kept = absorbFileIntoCrossFileDedup(state, [
      makeDeck('Transcript', [
        { name: '  WHAT is  glycolysis? ', back: '<p>Glucose breakdown</p>' },
        { name: 'What is the net ATP yield?', back: 'Two ATP' },
      ]),
    ]);
    expect(kept[0].cards.map((c) => c.name)).toEqual([
      'What is the net ATP yield?',
    ]);
    expect(state.crossDeckSuppressed).toBe(1);
    expect(state.suppressed).toBe(0);
  });

  it('keeps everything and suppresses nothing when history is empty', () => {
    const state = createCrossFileDedupState();
    const kept = absorbFileIntoCrossFileDedup(state, [
      makeDeck('Chapter', [{ name: 'What is osmosis?', back: 'Diffusion' }]),
    ]);
    expect(kept[0].cards).toHaveLength(1);
    expect(state.crossDeckSuppressed).toBe(0);
    expect(state.historicalKeys.size).toBe(0);
  });

  it('counts an earlier-file match as cross-file, a history match as cross-deck', () => {
    const state = createCrossFileDedupState([fp('Old fact', 'Old answer')]);
    absorbFileIntoCrossFileDedup(state, [
      makeDeck('A', [{ name: 'New fact', back: 'New answer' }]),
    ]);
    const second = absorbFileIntoCrossFileDedup(state, [
      makeDeck('B', [
        { name: 'New fact', back: 'New answer' },
        { name: 'Old fact', back: 'Old answer' },
      ]),
    ]);
    expect(second[0].cards).toHaveLength(0);
    expect(state.suppressed).toBe(1);
    expect(state.crossDeckSuppressed).toBe(1);
  });

  it('exposes the produced fingerprints, excluding seeded history', () => {
    const state = createCrossFileDedupState([fp('Old fact', 'Old answer')]);
    absorbFileIntoCrossFileDedup(state, [
      makeDeck('Chapter', [
        { name: 'New fact', back: 'New answer' },
        { name: 'Old fact', back: 'Old answer' },
      ]),
    ]);
    expect(collectNewFingerprints(state)).toEqual([
      fp('New fact', 'New answer'),
    ]);
  });

  it('does not thread historical content into the prompt front list', () => {
    const state = createCrossFileDedupState([fp('Secret prior fact', 'x')]);
    absorbFileIntoCrossFileDedup(state, [
      makeDeck('Chapter', [{ name: 'Visible fact', back: 'y' }]),
    ]);
    expect(state.fronts).toEqual(['Visible fact']);
  });
});

describe('generateDeckInfo — floor v1 (comprehensive CardOption)', () => {
  const sixChunkHtml = '<p>' + 'x'.repeat(CHUNK_SIZE * 5 + 100) + '</p>';

  function deckResponse(
    cardCount: number,
    frontPrefix = 'Card',
    deckName = 'Test Deck'
  ) {
    const cards = Array.from({ length: cardCount }, (_, i) => ({
      q: `${frontPrefix} ${i}`,
      a: `Answer ${i}`,
    }));
    return {
      content: [
        { type: 'text', text: JSON.stringify([{ deck: deckName, cards }]) },
      ],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1000, output_tokens: 500 },
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockStreamFn.mockReturnValue(mockStream);
    mockStream.on.mockReturnThis();
  });

  it('comprehensive off — existing behavior preserved: no top-up, no provenance stamps', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(5, `C${call++}`)
    );

    const result = await generateDeckInfo(sixChunkHtml, []);

    expect(mockStream.finalMessage).toHaveBeenCalledTimes(6);
    expect(result[0].cards.length).toBe(30);
    expect(
      result[0].cards.every(
        (c) => (c as { chunkIndex?: number }).chunkIndex === undefined
      )
    ).toBe(true);
  });

  it('stamps the request id on every chunk usage line', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(5, `C${call++}`)
    );
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    try {
      await generateDeckInfo(
        sixChunkHtml,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { userId: 42, requestId: 'req-0f1e2d3c' }
      );

      const usageLines = info.mock.calls
        .map((args) => String(args[0]))
        .filter((line) => line.startsWith('[claude-usage]'));
      expect(usageLines).toHaveLength(6);
      for (const line of usageLines) {
        expect(line).toContain('user=42 request=req-0f1e2d3c ');
      }
    } finally {
      info.mockRestore();
    }
  });

  it('gives every chunk call of one document the same document id, and the next document a new one', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(5, `C${call++}`)
    );
    const trackSpy = vi
      .spyOn(trackModule, 'track')
      .mockImplementation(() => undefined);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const documentIds = () =>
      trackSpy.mock.calls
        .filter(([name]) => name === 'ai_usage_recorded')
        .map(([, event]) => event?.props?.document_id);

    try {
      await generateDeckInfo(sixChunkHtml, []);
      const first = documentIds();
      trackSpy.mockClear();
      await generateDeckInfo(sixChunkHtml, []);
      const second = documentIds();

      expect(first).toHaveLength(6);
      expect(new Set(first).size).toBe(1);
      expect(first[0]).toMatch(/^[0-9a-f-]{36}$/);
      expect(new Set(second).size).toBe(1);
      expect(second[0]).not.toBe(first[0]);
      const doneLines = log.mock.calls.filter(
        ([msg]) => msg === '[Claude] All chunks done'
      );
      expect(doneLines.map(([, meta]) => meta.documentId)).toEqual([
        first[0],
        second[0],
      ]);
    } finally {
      trackSpy.mockRestore();
      info.mockRestore();
      log.mockRestore();
    }
  });

  it('comprehensive on — caps in-flight calls at 4 (semaphore)', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setImmediate(r));
      inFlight -= 1;
      return deckResponse(60, `C${call++}`);
    });

    await generateDeckInfo(
      sixChunkHtml,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        isPaying: true,
        userId: 42,
        comprehensive: true,
      }
    );

    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(mockStream.finalMessage).toHaveBeenCalledTimes(6);
  });

  it('comprehensive on — stamps chunkIndex provenance on every card', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(60, `C${call++}`)
    );

    const result = await generateDeckInfo(
      sixChunkHtml,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        isPaying: true,
        userId: 42,
        comprehensive: true,
      }
    );

    for (const card of result[0].cards) {
      expect(typeof (card as { chunkIndex?: number }).chunkIndex).toBe(
        'number'
      );
    }
  });

  it('comprehensive on — every chunk declined answers with the refusal and sends no top-up', async () => {
    mockStream.finalMessage.mockResolvedValue(refusedResponse());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const caught = await generateDeckInfo(
        sixChunkHtml,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { isPaying: true, userId: 42, comprehensive: true }
      ).catch((err: unknown) => err);

      expect(caught).toBeInstanceOf(ClaudeRefusalError);
      expect(mockStream.finalMessage).toHaveBeenCalledTimes(6);
    } finally {
      warn.mockRestore();
    }
  });

  it('comprehensive on — with nothing declined, each top-up round goes to the thinnest quarter of chunks', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () => {
      const index = call++;
      const thin = index === 2 || index === 4;
      return deckResponse(thin ? 1 : 10, 'C' + index);
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      await generateDeckInfo(
        sixChunkHtml,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { isPaying: true, userId: 42, comprehensive: true }
      );

      const sentChunks = log.mock.calls
        .filter(([msg]) => msg === '[Claude] Sending request to Claude API')
        .map(([, meta]) => (meta as { chunkIndex: number }).chunkIndex);
      expect(sentChunks).toEqual([0, 1, 2, 3, 4, 5, 2, 4, 0, 1]);
    } finally {
      log.mockRestore();
    }
  });

  it('comprehensive on — a refusal that salvaged cards ships them', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      call++ === 0
        ? { ...salvageableTruncatedResponse(), stop_reason: 'refusal' }
        : deckResponse(5, 'C' + call)
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    try {
      const result = await generateDeckInfo(
        sixChunkHtml,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { isPaying: true, userId: 42, comprehensive: true }
      );

      const fronts = result.flatMap((deck) => deck.cards.map((c) => c.name));
      expect(fronts).toEqual(
        expect.arrayContaining(['SALVAGE-Q1', 'SALVAGE-Q2'])
      );
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });

  const comprehensiveRun = () =>
    generateDeckInfo(
      sixChunkHtml,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { isPaying: true, userId: 42, comprehensive: true }
    );

  it('comprehensive on — a declined chunk beside chunks with no cards answers with the refusal', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      call++ === 0 ? refusedResponse() : emptyDeckResponse()
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      const caught = await comprehensiveRun().catch((err: unknown) => err);

      expect(caught).toBeInstanceOf(ClaudeRefusalError);
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });

  it('comprehensive on — a declined chunk and a passing failure with no cards answer with the passing failure', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () => {
      const index = call++;
      if (index === 0) return refusedResponse();
      if (index === 1) throw new Error('overloaded');
      return emptyDeckResponse();
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      const caught = await comprehensiveRun().catch((err: unknown) => err);

      expect(caught).not.toBeInstanceOf(ClaudeRefusalError);
      expect((caught as Error).message).toBe('overloaded');
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });

  it('comprehensive on — chunks that fail for a moment with no refusal still return no cards, as before', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () => {
      if (call++ === 0) throw new Error('overloaded');
      return emptyDeckResponse();
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      const result = await comprehensiveRun();
      expect(result.flatMap((deck) => deck.cards)).toEqual([]);
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });

  it('comprehensive on — top-ups never resend a chunk whose split half was declined', async () => {
    let fullCalls = 0;
    let halfCalls = 0;
    const respondToHalf = () =>
      halfCalls++ === 0 ? refusedResponse() : deckResponse(1, 'Half');
    const respondToFullChunk = () =>
      fullCalls++ === 0
        ? truncatedResponse()
        : deckResponse(5, 'C' + fullCalls);
    mockStreamFn.mockImplementation(
      (params: { messages: Array<{ content: Array<{ text: string }> }> }) => {
        const isHalf =
          params.messages[0].content[0].text.length < CHUNK_SIZE * 0.6;
        const response = isHalf ? respondToHalf() : respondToFullChunk();
        return {
          ...mockStream,
          finalMessage: vi.fn().mockResolvedValue(response),
        };
      }
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    try {
      await comprehensiveRun();

      const sentChunks = log.mock.calls
        .filter(([msg]) => msg === '[Claude] Sending request to Claude API')
        .map(([, meta]) => (meta as { chunkIndex: number }).chunkIndex);
      expect(sentChunks.length).toBeGreaterThan(8);
      expect(sentChunks.filter((idx) => idx === 0)).toHaveLength(3);
    } finally {
      log.mockRestore();
      warn.mockRestore();
      info.mockRestore();
    }
  });

  it('comprehensive on — top-ups never resend a declined chunk', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      call++ === 0 ? refusedResponse() : deckResponse(5, 'C' + call)
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      await generateDeckInfo(
        sixChunkHtml,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { isPaying: true, userId: 42, comprehensive: true }
      );

      const sentChunks = log.mock.calls
        .filter(([msg]) => msg === '[Claude] Sending request to Claude API')
        .map(([, meta]) => (meta as { chunkIndex: number }).chunkIndex);
      expect(sentChunks.length).toBeGreaterThan(6);
      expect(sentChunks.filter((idx) => idx === 0)).toHaveLength(1);
    } finally {
      log.mockRestore();
      warn.mockRestore();
    }
  });

  it('comprehensive on — total ≥ floor after first round skips top-up', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(60, `C${call++}`)
    );

    await generateDeckInfo(
      sixChunkHtml,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        isPaying: true,
        userId: 42,
        comprehensive: true,
      }
    );

    expect(mockStream.finalMessage).toHaveBeenCalledTimes(6);
  });

  it('comprehensive on — total < floor triggers a top-up round', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () => {
      const c = call++;
      if (c < 6) return deckResponse(20, `Initial${c}`);
      return deckResponse(50, `Topup${c}`);
    });

    await generateDeckInfo(
      sixChunkHtml,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        isPaying: true,
        userId: 42,
        comprehensive: true,
      }
    );

    expect(mockStream.finalMessage.mock.calls.length).toBeGreaterThan(6);
    expect(mockStream.finalMessage.mock.calls.length).toBeLessThanOrEqual(
      6 + 6 + 6
    );
  });

  it('comprehensive on — top-up loop runs at most 2 rounds even when never reaching floor', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(5, `Round${call++}`)
    );

    await generateDeckInfo(
      sixChunkHtml,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        isPaying: true,
        userId: 42,
        comprehensive: true,
      }
    );

    expect(mockStream.finalMessage).toHaveBeenCalledTimes(6 + 2 + 2);
  });

  it('comprehensive on — top-up rounds ask for low effort like the first round', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(5, `Round${call++}`)
    );

    await generateDeckInfo(
      sixChunkHtml,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        isPaying: true,
        userId: 42,
        comprehensive: true,
      }
    );

    expect(
      mockStreamFn.mock.calls.map(([params]) => params.output_config)
    ).toEqual(Array.from({ length: 6 + 2 + 2 }, () => ({ effort: 'low' })));
  });

  it('comprehensive on but isPaying=false — no top-up, no floor enforcement', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(5, `C${call++}`)
    );

    await generateDeckInfo(
      sixChunkHtml,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        isPaying: false,
        userId: 42,
        comprehensive: true,
      }
    );

    expect(mockStream.finalMessage).toHaveBeenCalledTimes(6);
  });

  it('isPaying=true but comprehensive off — no top-up, no floor enforcement', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(5, `C${call++}`)
    );

    await generateDeckInfo(
      sixChunkHtml,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        isPaying: true,
        userId: 42,
        comprehensive: false,
      }
    );

    expect(mockStream.finalMessage).toHaveBeenCalledTimes(6);
  });

  it('comprehensive on — emits ai_conversion_completed event with required fields including comprehensive', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(50, `C${call++}`)
    );

    const trackSpy = vi
      .spyOn(trackModule, 'track')
      .mockImplementation(() => undefined);

    try {
      await generateDeckInfo(
        sixChunkHtml,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          isPaying: true,
          userId: 42,
          comprehensive: true,
        }
      );

      const completedCall = trackSpy.mock.calls.find(
        (call: unknown[]) => call[0] === 'ai_conversion_completed'
      );
      expect(completedCall).toBeDefined();
      const props = (completedCall![1] as { props?: Record<string, unknown> })
        .props;
      expect(props).toMatchObject({
        card_count: expect.any(Number),
        chunks: expect.any(Number),
        top_up_rounds: expect.any(Number),
        cost_usd: expect.any(Number),
        elapsed_ms: expect.any(Number),
        comprehensive: true,
      });
    } finally {
      trackSpy.mockRestore();
    }
  });

  it.each([
    ['declined with nothing written', refusedResponse(), false],
    [
      'declined with prose that holds no cards',
      {
        content: [{ type: 'text', text: 'I am not able to help with this.' }],
        stop_reason: 'refusal',
        usage: { input_tokens: 100, output_tokens: 10 },
      },
      false,
    ],
    [
      'declined after writing cards',
      {
        content: [{ type: 'text', text: FAKE_DECK_JSON }],
        stop_reason: 'refusal',
        usage: { input_tokens: 100, output_tokens: 50 },
      },
      true,
    ],
    ['answered', fakeResponse(), true],
  ])(
    'bills a chunk %s only when it wrote something usable',
    async (_label, response, billed) => {
      mockStream.finalMessage.mockResolvedValue(response);
      const trackSpy = vi
        .spyOn(trackModule, 'track')
        .mockImplementation(() => undefined);
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);

      try {
        await generateDeckInfo(
          '<p>The cell is the basic unit of life.</p>',
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { isPaying: true, userId: 42 }
        ).catch(() => undefined);

        const usage = trackSpy.mock.calls.filter(
          (call: unknown[]) => call[0] === 'ai_usage_recorded'
        );
        expect(usage).toHaveLength(1);
        const props = (usage[0][1] as { props: Record<string, unknown> }).props;
        expect(props.billable).toBe(billed ? undefined : false);
      } finally {
        trackSpy.mockRestore();
        warn.mockRestore();
      }
    }
  );

  it('attributes every ai_usage_recorded event to the converting user', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(50, `C${call++}`)
    );

    const trackSpy = vi
      .spyOn(trackModule, 'track')
      .mockImplementation(() => undefined);

    try {
      await generateDeckInfo(
        sixChunkHtml,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          isPaying: true,
          userId: 42,
          comprehensive: true,
        }
      );

      const usageCalls = trackSpy.mock.calls.filter(
        (call: unknown[]) => call[0] === 'ai_usage_recorded'
      );
      expect(usageCalls.length).toBeGreaterThan(0);
      for (const usageCall of usageCalls) {
        expect((usageCall[1] as { userId?: number | null }).userId).toBe(42);
      }
    } finally {
      trackSpy.mockRestore();
    }
  });

  it('comprehensive on — prices ai_conversion_completed cost_usd at the conversion model rate', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(50, `C${call++}`)
    );

    const trackSpy = vi
      .spyOn(trackModule, 'track')
      .mockImplementation(() => undefined);

    try {
      await generateDeckInfo(
        sixChunkHtml,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          isPaying: true,
          userId: 42,
          comprehensive: true,
        }
      );

      const completedCall = trackSpy.mock.calls.find(
        (c: unknown[]) => c[0] === 'ai_conversion_completed'
      );
      const props = (completedCall![1] as { props: { cost_usd: number } })
        .props;
      const sonnet5CostPerCall = (1000 * 2 + 500 * 10) / 1_000_000;
      expect(props.cost_usd).toBe(
        Math.round(
          mockStream.finalMessage.mock.calls.length *
            sonnet5CostPerCall *
            10_000
        ) / 10_000
      );
    } finally {
      trackSpy.mockRestore();
    }
  });

  it('comprehensive off — does NOT emit ai_conversion_completed event', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(5, `C${call++}`)
    );

    const trackSpy = vi
      .spyOn(trackModule, 'track')
      .mockImplementation(() => undefined);

    try {
      await generateDeckInfo(sixChunkHtml, []);

      const completedCall = trackSpy.mock.calls.find(
        (call: unknown[]) => call[0] === 'ai_conversion_completed'
      );
      expect(completedCall).toBeUndefined();
    } finally {
      trackSpy.mockRestore();
    }
  });

  it('comprehensive on — top-up stops early when a round yields zero net-new cards', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () => {
      const c = call++;
      if (c < 6) return deckResponse(10, `Initial${c}`);
      return deckResponse(10, 'Initial0');
    });

    await generateDeckInfo(
      sixChunkHtml,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        isPaying: true,
        userId: 42,
        comprehensive: true,
      }
    );

    expect(mockStream.finalMessage).toHaveBeenCalledTimes(6 + 2);
  });
});

describe('floor v1 — card-size scaled bounds', () => {
  const sixChunkHtml = '<p>' + 'x'.repeat(CHUNK_SIZE * 5 + 100) + '</p>';
  const comprehensiveOpts = { isPaying: true, userId: 42, comprehensive: true };

  function deckResponse(cardCount: number, frontPrefix = 'Card') {
    const cards = Array.from({ length: cardCount }, (_, i) => ({
      q: `${frontPrefix} ${i}`,
      a: `Answer ${i}`,
    }));
    return {
      content: [
        { type: 'text', text: JSON.stringify([{ deck: 'Test Deck', cards }]) },
      ],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1000, output_tokens: 500 },
    };
  }

  function convertWithSize(size: string | undefined) {
    return generateDeckInfo(
      sixChunkHtml,
      [],
      undefined,
      undefined,
      undefined,
      size,
      undefined,
      comprehensiveOpts
    );
  }

  function sentUserMessages(): string[] {
    return mockStreamFn.mock.calls.map((c) => {
      const content = (
        c[0] as {
          messages: Array<{ content: string | Array<{ text: string }> }>;
        }
      ).messages[0].content;
      return typeof content === 'string'
        ? content
        : content.map((b) => b.text).join('');
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockStreamFn.mockReturnValue(mockStream);
    mockStream.on.mockReturnThis();
  });

  it('resolveFloorV1Bounds maps each size and defaults junk to medium', () => {
    expect(resolveFloorV1Bounds('short')).toEqual({ floor: 200, ceiling: 500 });
    expect(resolveFloorV1Bounds('medium')).toEqual({
      floor: 150,
      ceiling: 400,
    });
    expect(resolveFloorV1Bounds('detailed')).toEqual({
      floor: 80,
      ceiling: 250,
    });
    expect(resolveFloorV1Bounds(undefined)).toEqual({
      floor: 150,
      ceiling: 400,
    });
    expect(resolveFloorV1Bounds('nonsense')).toEqual({
      floor: 150,
      ceiling: 400,
    });
  });

  it('detailed run above its 80-card floor skips top-up where short would top up', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(20, `D${call++}`)
    );
    await convertWithSize('detailed');
    expect(mockStream.finalMessage).toHaveBeenCalledTimes(6);

    vi.clearAllMocks();
    mockStreamFn.mockReturnValue(mockStream);
    mockStream.on.mockReturnThis();
    let call2 = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(20, `S${call2++}`)
    );
    await convertWithSize('short');
    expect(mockStream.finalMessage.mock.calls.length).toBeGreaterThan(6);
  });

  it('detailed run clamps the total at its 250-card ceiling', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(60, `D${call++}`)
    );
    const result = await convertWithSize('detailed');
    const total = result.reduce((sum, d) => sum + d.cards.length, 0);
    expect(total).toBe(250);
  });

  it('detailed run over the ceiling keeps cards from every chunk, not just the start', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(60, `D${call++}`)
    );
    const result = await convertWithSize('detailed');

    const total = result.reduce((sum, d) => sum + d.cards.length, 0);
    expect(total).toBe(250);

    const perChunk = new Map<number, number>();
    for (const deck of result) {
      for (const card of deck.cards) {
        const idx = card.chunkIndex ?? -1;
        perChunk.set(idx, (perChunk.get(idx) ?? 0) + 1);
      }
    }
    expect(perChunk.size).toBe(6);
    for (const count of perChunk.values()) {
      expect(count).toBeGreaterThan(0);
    }
  });

  it('emits clamped_from on ai_conversion_completed only when the ceiling clamped', async () => {
    const trackSpy = vi
      .spyOn(trackModule, 'track')
      .mockImplementation(() => undefined);
    try {
      let call = 0;
      mockStream.finalMessage.mockImplementation(async () =>
        deckResponse(60, `D${call++}`)
      );
      await convertWithSize('detailed');
      const clampedCall = trackSpy.mock.calls.find(
        (c: unknown[]) => c[0] === 'ai_conversion_completed'
      );
      expect(
        (clampedCall![1] as { props: Record<string, unknown> }).props
      ).toMatchObject({ card_count: 250, clamped_from: 360 });

      trackSpy.mockClear();
      vi.clearAllMocks();
      mockStreamFn.mockReturnValue(mockStream);
      mockStream.on.mockReturnThis();
      let call2 = 0;
      mockStream.finalMessage.mockImplementation(async () =>
        deckResponse(20, `E${call2++}`)
      );
      await convertWithSize('detailed');
      const unclampedCall = trackSpy.mock.calls.find(
        (c: unknown[]) => c[0] === 'ai_conversion_completed'
      );
      const props = (unclampedCall![1] as { props: Record<string, unknown> })
        .props;
      expect(props.clamped_from).toBeUndefined();
    } finally {
      trackSpy.mockRestore();
    }
  });

  it('detailed top-up rounds ask for multi-fact cards, not single-fact ones', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(10, `D${call++}`)
    );
    await convertWithSize('detailed');
    const topUpMessages = sentUserMessages().filter((m) =>
      m.includes('Do NOT repeat any of these fronts')
    );
    expect(topUpMessages.length).toBeGreaterThan(0);
    for (const message of topUpMessages) {
      expect(message).toContain('keeping 3-4 related facts per card');
      expect(message).not.toContain('single-fact');
    }
  });

  it('medium top-up rounds keep the single-fact wording', async () => {
    let call = 0;
    mockStream.finalMessage.mockImplementation(async () =>
      deckResponse(10, `M${call++}`)
    );
    await convertWithSize('medium');
    const topUpMessages = sentUserMessages().filter((m) =>
      m.includes('Do NOT repeat any of these fronts')
    );
    expect(topUpMessages.length).toBeGreaterThan(0);
    for (const message of topUpMessages) {
      expect(message).toContain('single-fact');
    }
  });

  it('SYSTEM_PROMPT puts multiple-choice options on the front and only the answer on the back', () => {
    expect(SYSTEM_PROMPT).toContain(
      "q = the question plus every option in source order; a = only the correct option's letter"
    );
    expect(SYSTEM_PROMPT).toContain('Never put the options on a');
    expect(SYSTEM_PROMPT).toContain(
      'Without a marked answer, treat the text as ordinary content'
    );
  });

  it('SYSTEM_PROMPT keeps list cloze deletions on one card unless instructed otherwise', () => {
    expect(SYSTEM_PROMPT).toContain('one card per list, not one card per item');
    expect(SYSTEM_PROMPT).toContain(
      "unless the user's instructions ask for separate cards"
    );
  });

  it('SYSTEM_PROMPT defers min-info and density rules to the Card size directive', () => {
    expect(SYSTEM_PROMPT).toContain(
      'The Card size directive in the user message overrides these rules the same way'
    );
    expect(SYSTEM_PROMPT).toContain(
      'when density and card size conflict, prefer fuller cards over more cards'
    );
  });
});

describe('generateDeckInfo — card with a missing answer field', () => {
  const textHtml =
    '<html><body><h1>Cells</h1><p>The cell is the basic unit of life.</p></body></html>';

  function responseWith(cards: Array<Record<string, unknown>>) {
    return {
      content: [
        { type: 'text', text: JSON.stringify([{ deck: 'Biology', cards }]) },
      ],
      stop_reason: 'end_turn',
      usage: { input_tokens: 100, output_tokens: 50 },
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockStreamFn.mockReturnValue(mockStream);
    mockStream.on.mockReturnThis();
  });

  it('converts a cloze card that omits the answer field instead of failing the chunk', async () => {
    mockStream.finalMessage.mockResolvedValue(
      responseWith([
        { q: 'The {{c1::cell}} is the basic unit of life', cloze: true },
      ])
    );

    const result = await generateDeckInfo(textHtml, []);

    const cards = result.flatMap((deck) => deck.cards);
    expect(cards).toHaveLength(1);
    expect(cards[0].cloze).toBe(true);
    expect(cards[0].back).toBe('');
  });

  it('converts a basic card whose answer is undefined instead of throwing', async () => {
    mockStream.finalMessage.mockResolvedValue(
      responseWith([{ q: 'What is the basic unit of life?' }])
    );

    const result = await generateDeckInfo(textHtml, []);

    const cards = result.flatMap((deck) => deck.cards);
    expect(cards).toHaveLength(1);
    expect(cards[0].back).toBe('');
  });
});

describe('generateDeckInfo — card with a missing front field', () => {
  const textHtml =
    '<html><body><h1>Cells</h1><p>The cell is the basic unit of life.</p></body></html>';

  function responseWith(cards: Array<Record<string, unknown>>) {
    return {
      content: [
        { type: 'text', text: JSON.stringify([{ deck: 'Biology', cards }]) },
      ],
      stop_reason: 'end_turn',
      usage: { input_tokens: 100, output_tokens: 50 },
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockStreamFn.mockReturnValue(mockStream);
    mockStream.on.mockReturnThis();
  });

  it('keeps the other cards when one card has no front field', async () => {
    mockStream.finalMessage.mockResolvedValue(
      responseWith([
        { a: 'An answer with no question' },
        { q: 'What is the basic unit of life?', a: 'The cell' },
      ])
    );

    const result = await generateDeckInfo(textHtml, []);

    const cards = result.flatMap((deck) => deck.cards);
    expect(cards).toHaveLength(1);
    expect(cards[0].name).toBe('What is the basic unit of life?');
    expect(cards[0].back).toBe('The cell');
  });

  it('skips cards whose front is not a string or is blank', async () => {
    mockStream.finalMessage.mockResolvedValue(
      responseWith([
        { q: 42, a: 'Numeric front' },
        { q: '   ', a: 'Blank front' },
        { q: 'Kept card?', a: 'Yes' },
      ])
    );

    const result = await generateDeckInfo(textHtml, []);

    const cards = result.flatMap((deck) => deck.cards);
    expect(cards).toHaveLength(1);
    expect(cards[0].name).toBe('Kept card?');
  });

  it('keeps other decks when one deck has a malformed cards value', async () => {
    mockStream.finalMessage.mockResolvedValue({
      content: [
        {
          type: 'text',
          text: JSON.stringify([
            { deck: 'Broken', cards: 'not-an-array' },
            { deck: 'Biology', cards: [{ q: 'Kept card?', a: 'Yes' }] },
          ]),
        },
      ],
      stop_reason: 'end_turn',
      usage: { input_tokens: 100, output_tokens: 50 },
    });

    const result = await generateDeckInfo(textHtml, []);

    const cards = result.flatMap((deck) => deck.cards);
    expect(cards).toHaveLength(1);
    expect(cards[0].name).toBe('Kept card?');
  });
});

describe('buildUserContentBlocks — cache-safe split', () => {
  const content = '<details><summary>Q</summary>A</details>';
  const media = ['diagram.png', 'photo.jpg'];

  it('concatenates back to exactly the single-string prompt', () => {
    const blocks = buildUserContentBlocks(
      content,
      media,
      'Focus on definitions',
      'heading-driven fragment',
      'detailed',
      {
        templateName: 'n2a-basic',
        fields: [{ name: 'Front', instruction: 'the term' }],
      }
    );
    const joined = blocks.map((b) => b.text).join('');
    expect(joined).toBe(
      buildUserMessage(
        content,
        media,
        'Focus on definitions',
        'heading-driven fragment',
        'detailed',
        {
          templateName: 'n2a-basic',
          fields: [{ name: 'Front', instruction: 'the term' }],
        }
      )
    );
  });

  it('marks only the content prefix for caching', () => {
    const blocks = buildUserContentBlocks(
      content,
      media,
      'Focus on definitions',
      '',
      undefined,
      undefined
    );
    expect(blocks).toHaveLength(2);
    expect(blocks[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(blocks[0].text).toContain(content);
    expect(blocks[0].text).toContain('diagram.png');
    expect(blocks[1].cache_control).toBeUndefined();
    expect(blocks[1].text).toContain('Focus on definitions');
  });

  it('returns a single cached block when there are no trailing sections', () => {
    const blocks = buildUserContentBlocks(content, [], undefined, '');
    expect(blocks).toHaveLength(1);
    expect(blocks[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(blocks[0].text).toBe(buildUserMessage(content, [], undefined, ''));
  });
});

describe('generateDeckInfo — conversion result cache', () => {
  const textHtml =
    '<html><body><h1>Cells</h1><p>The cell is the basic unit of life.</p></body></html>';

  function makeStore(initial?: DeckInfo[]) {
    const saved: DeckInfo[][] = [];
    const store = {
      get: vi.fn(async () => initial),
      save: vi.fn(async (entry: { result: DeckInfo[] }) => {
        saved.push(entry.result);
      }),
    };
    return { store, saved };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockStreamFn.mockReturnValue(mockStream);
    mockStream.on.mockReturnThis();
    mockStream.finalMessage.mockResolvedValue(fakeResponse());
  });

  it('calls Claude and stores the result on a cache miss', async () => {
    const { store, saved } = makeStore(undefined);
    const result = await generateDeckInfo(
      textHtml,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { conversionResultCache: store }
    );
    expect(mockStreamFn).toHaveBeenCalledTimes(1);
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(saved[0]).toEqual(result);
  });

  it('returns cached decks and never calls Claude on a hit', async () => {
    const cached: DeckInfo[] = [
      {
        name: 'Cached Deck',
        image: '',
        style: null,
        id: 7,
        settings: {},
        cards: [
          {
            name: 'cached front',
            back: 'cached back',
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
    const { store } = makeStore(cached);
    const result = await generateDeckInfo(
      textHtml,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { conversionResultCache: store }
    );
    expect(mockStreamFn).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
    expect(result).toEqual(cached);
  });

  it('bypasses the cache for the PDF image fallback path', async () => {
    const { store } = makeStore(undefined);
    await generateDeckInfo(
      textHtml,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        conversionResultCache: store,
        pdfImageFallback: { mediaBaseDir: '/tmp/ws' },
      }
    ).catch(() => undefined);
    expect(store.get).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
  });

  describe('a result with missing sections', () => {
    const htmlTwoChunks = '<p>' + 'x'.repeat(CHUNK_SIZE - 10) + '</p><p>y</p>';
    const htmlSplittable =
      '<details>' +
      'x'.repeat(QUARTER_CHUNK) +
      '</details><details>' +
      'y'.repeat(QUARTER_CHUNK) +
      '</details>';
    let quiet: Array<{ mockRestore: () => void }>;

    beforeEach(() => {
      quiet = (['warn', 'info', 'error'] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation(() => undefined)
      );
    });

    afterEach(() => {
      quiet.forEach((spy) => spy.mockRestore());
    });

    async function convert(
      html: string,
      options: Record<string, unknown> = {},
      cardStyle?: string
    ): Promise<{
      result: DeckInfo[];
      store: ReturnType<typeof makeStore>['store'];
    }> {
      const { store } = makeStore(undefined);
      const result = await generateDeckInfo(
        html,
        [],
        undefined,
        undefined,
        cardStyle,
        undefined,
        undefined,
        { conversionResultCache: store, ...options }
      );
      return { result, store };
    }

    const headingHtml =
      '<h1>Cells</h1><p>The cell is the basic unit of life.</p>' +
      '<h1>Tissues</h1><p>Tissues are groups of similar cells.</p>';

    it.each([
      ['default', htmlTwoChunks, undefined],
      ['heading-driven', headingHtml, 'heading-driven'],
    ])(
      'is not stored when one chunk was declined (%s)',
      async (_style, html, cardStyle) => {
        mockStream.finalMessage
          .mockResolvedValueOnce(fakeResponse())
          .mockResolvedValueOnce(refusedResponse());

        const { result, store } = await convert(html, {}, cardStyle);

        expect(result[0].cards.length).toBeGreaterThan(0);
        expect(store.save).not.toHaveBeenCalled();
      }
    );

    it('is not stored when Claude declined part of a chunk after writing cards', async () => {
      mockStream.finalMessage.mockResolvedValueOnce({
        content: [{ type: 'text', text: FAKE_DECK_JSON }],
        stop_reason: 'refusal',
        usage: { input_tokens: 100, output_tokens: 50 },
      });

      const { result, store } = await convert(textHtml);

      expect(result[0].cards.length).toBeGreaterThan(0);
      expect(store.save).not.toHaveBeenCalled();
    });

    it('is stored when a chunk held nothing to make cards from', async () => {
      mockStream.finalMessage
        .mockResolvedValueOnce(fakeResponse())
        .mockResolvedValueOnce({
          content: [
            {
              type: 'text',
              text: 'This section is a table of contents, so there is no flashcard content here.',
            },
          ],
          stop_reason: 'end_turn',
          usage: { input_tokens: 100, output_tokens: 50 },
        });

      const { result, store } = await convert(htmlTwoChunks);

      expect(result[0].cards.length).toBeGreaterThan(0);
      expect(store.save).toHaveBeenCalledTimes(1);
    });

    it('is not stored when one chunk failed', async () => {
      mockStream.finalMessage
        .mockResolvedValueOnce(fakeResponse())
        .mockRejectedValueOnce(new Error('overloaded'));

      const { result, store } = await convert(htmlTwoChunks);

      expect(result[0].cards.length).toBeGreaterThan(0);
      expect(store.save).not.toHaveBeenCalled();
    });

    it('is not stored when a truncated chunk kept only one half', async () => {
      mockStream.finalMessage
        .mockResolvedValueOnce(truncatedResponse())
        .mockResolvedValueOnce(fakeResponse())
        .mockResolvedValueOnce(truncatedResponse())
        .mockResolvedValueOnce(truncatedResponse())
        .mockResolvedValueOnce(truncatedResponse());

      const { result, store } = await convert(htmlSplittable);

      expect(result[0].cards.length).toBeGreaterThan(0);
      expect(store.save).not.toHaveBeenCalled();
    });

    it('is not stored when a truncated chunk shipped only its salvaged cards', async () => {
      mockStream.finalMessage
        .mockResolvedValueOnce(salvageableTruncatedResponse())
        .mockResolvedValue(truncatedResponse());

      const { result, store } = await convert(textHtml);

      expect(result[0].cards.length).toBeGreaterThan(0);
      expect(store.save).not.toHaveBeenCalled();
    });

    it('is stored when every comprehensive chunk answered and only a top-up failed', async () => {
      mockStream.finalMessage
        .mockResolvedValueOnce(fakeResponse())
        .mockResolvedValueOnce(fakeResponse())
        .mockRejectedValue(new Error('overloaded'));

      const { result, store } = await convert(htmlTwoChunks, {
        isPaying: true,
        comprehensive: true,
      });

      expect(mockStream.finalMessage.mock.calls.length).toBeGreaterThan(2);
      expect(result[0].cards.length).toBeGreaterThan(0);
      expect(store.save).toHaveBeenCalledTimes(1);
    });

    it('is not stored when a comprehensive chunk was declined', async () => {
      mockStream.finalMessage
        .mockResolvedValueOnce(fakeResponse())
        .mockResolvedValueOnce(refusedResponse());

      const { result, store } = await convert(htmlTwoChunks, {
        isPaying: true,
        comprehensive: true,
      });

      expect(result[0].cards.length).toBeGreaterThan(0);
      expect(store.save).not.toHaveBeenCalled();
    });

    it('is stored when every chunk answered', async () => {
      const { store } = await convert(htmlTwoChunks);

      expect(mockStream.finalMessage).toHaveBeenCalledTimes(2);
      expect(store.save).toHaveBeenCalledTimes(1);
    });
  });

  it('converts fresh when the cache read throws', async () => {
    const store = {
      get: vi.fn().mockRejectedValue(new Error('db down')),
      save: vi.fn().mockResolvedValue(undefined),
    };
    const result = await generateDeckInfo(
      textHtml,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { conversionResultCache: store }
    );
    expect(mockStreamFn).toHaveBeenCalledTimes(1);
    expect(result.length).toBeGreaterThan(0);
  });
});

describe('thinDecksToCeiling', () => {
  function card(name: string, chunkIndex: number): CardInfo {
    return {
      name,
      back: `back ${name}`,
      tags: [],
      cloze: false,
      number: 0,
      enableInput: false,
      answer: '',
      media: [],
      chunkIndex,
    };
  }

  function deckOfChunk(chunkIndex: number, count: number): DeckInfo {
    return {
      name: `Chunk ${chunkIndex}`,
      image: '',
      style: null,
      id: chunkIndex,
      settings: {},
      cards: Array.from({ length: count }, (_, i) =>
        card(`c${chunkIndex}-${i}`, chunkIndex)
      ),
    };
  }

  function perChunkCounts(decks: DeckInfo[]): Map<number, number> {
    const counts = new Map<number, number>();
    for (const deck of decks) {
      for (const c of deck.cards) {
        const key = c.chunkIndex ?? -1;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return counts;
  }

  function total(decks: DeckInfo[]): number {
    return decks.reduce((sum, d) => sum + d.cards.length, 0);
  }

  it('returns the decks unchanged when the total is within the ceiling', () => {
    const decks = [deckOfChunk(0, 10), deckOfChunk(1, 10)];
    expect(thinDecksToCeiling(decks, 250)).toBe(decks);
  });

  it('thins to exactly the ceiling and keeps at least one card per chunk', () => {
    const decks = Array.from({ length: 6 }, (_, i) => deckOfChunk(i, 60));
    const thinned = thinDecksToCeiling(decks, 250);

    expect(total(thinned)).toBe(250);
    const counts = perChunkCounts(thinned);
    expect(counts.size).toBe(6);
    for (const count of counts.values()) {
      expect(count).toBeGreaterThanOrEqual(1);
    }
    const values = [...counts.values()];
    expect(Math.max(...values) - Math.min(...values)).toBeLessThanOrEqual(1);
  });

  it('keeps a tiny chunk that proportional rounding would drop to zero', () => {
    const decks = [deckOfChunk(0, 1), deckOfChunk(1, 500)];
    const thinned = thinDecksToCeiling(decks, 100);

    expect(total(thinned)).toBe(100);
    const counts = perChunkCounts(thinned);
    expect(counts.get(0)).toBe(1);
    expect(counts.get(1)).toBe(99);
  });

  it('is deterministic — identical input yields identical kept cards', () => {
    const build = () => Array.from({ length: 5 }, (_, i) => deckOfChunk(i, 40));
    const first = thinDecksToCeiling(build(), 120);
    const second = thinDecksToCeiling(build(), 120);
    const fronts = (decks: DeckInfo[]) =>
      decks.flatMap((d) => d.cards.map((c) => c.name));
    expect(fronts(first)).toEqual(fronts(second));
  });

  it('spreads the keepers across chunks when the ceiling is below the chunk count', () => {
    const counts = [5, 5, 5, 5, 5, 5];
    const keep = allocateCeilingKeepCounts(counts, 3);
    expect(keep.reduce((sum, value) => sum + value, 0)).toBe(3);
    expect(keep).toEqual([1, 0, 1, 0, 1, 0]);
  });

  it('allocation sums to the ceiling and never exceeds any chunk count', () => {
    const counts = [60, 60, 60, 60, 60, 60];
    const keep = allocateCeilingKeepCounts(counts, 250);
    expect(keep.reduce((sum, value) => sum + value, 0)).toBe(250);
    keep.forEach((value, index) => {
      expect(value).toBeGreaterThanOrEqual(1);
      expect(value).toBeLessThanOrEqual(counts[index]);
    });
  });
});

describe('bundledMediaName', () => {
  it('leaves a root-level filename unchanged', () => {
    expect(bundledMediaName('image.png')).toBe('image.png');
  });

  it('folder-qualifies a nested path into one flat filename', () => {
    expect(bundledMediaName('folderA/image.png')).toBe('folderA_image.png');
  });

  it('normalises backslashes and leading slashes', () => {
    expect(bundledMediaName('/a\\b/image.png')).toBe('a_b_image.png');
  });

  it('keeps paths that would otherwise collide distinct by escaping _', () => {
    const names = [
      bundledMediaName('a_b/c.png'),
      bundledMediaName('a/b_c.png'),
      bundledMediaName('a_b_c.png'),
    ];
    expect(names).toEqual(['a__b_c.png', 'a_b__c.png', 'a__b__c.png']);
    expect(new Set(names).size).toBe(3);
  });
});

describe('expandCompactDeckInfo — media bundling', () => {
  it('bundles an <img> the model used but did not declare in media', () => {
    const decks = expandCompactDeckInfo(
      [
        {
          deck: 'Deck',
          cards: [{ q: 'Q', a: 'See <img src="diagram.png"> here' }],
        },
      ],
      ['diagram.png'],
      null
    );

    const card = decks[0].cards[0];
    expect(card.media).toEqual([{ path: 'diagram.png', name: 'diagram.png' }]);
    expect(card.back).toContain('<img src="diagram.png">');
  });

  it('keeps two same-named images from different folders apart', () => {
    const decks = expandCompactDeckInfo(
      [
        {
          deck: 'Deck',
          cards: [
            {
              q: 'Q',
              a: '<img src="folderA/image.png"><img src="folderB/image.png">',
            },
          ],
        },
      ],
      ['folderA/image.png', 'folderB/image.png'],
      null
    );

    const card = decks[0].cards[0];
    expect(card.media).toEqual([
      { path: 'folderA/image.png', name: 'folderA_image.png' },
      { path: 'folderB/image.png', name: 'folderB_image.png' },
    ]);
    expect(card.back).toContain('<img src="folderA_image.png">');
    expect(card.back).toContain('<img src="folderB_image.png">');
    expect(card.back).not.toContain('folderA/image.png');
  });

  it('resolves a bare declared filename to its folder-qualified source', () => {
    const decks = expandCompactDeckInfo(
      [
        {
          deck: 'Deck',
          cards: [{ q: 'Q', a: '<img src="image.png">', media: ['image.png'] }],
        },
      ],
      ['chapter-3/image.png'],
      null
    );

    const card = decks[0].cards[0];
    expect(card.media).toEqual([
      { path: 'chapter-3/image.png', name: 'chapter-3_image.png' },
    ]);
    expect(card.back).toContain('<img src="chapter-3_image.png">');
  });

  it('does not count an http image as bundled media', () => {
    const decks = expandCompactDeckInfo(
      [
        {
          deck: 'Deck',
          cards: [{ q: 'Q', a: '<img src="https://example.com/x.png">' }],
        },
      ],
      [],
      null
    );

    expect(decks[0].cards[0].media).toEqual([]);
    expect(decks[0].cards[0].back).toContain(
      '<img src="https://example.com/x.png">'
    );
  });

  it('matches a folder-prefixed reference to a root-level upload file', () => {
    const decks = expandCompactDeckInfo(
      [
        {
          deck: 'Deck',
          cards: [{ q: 'Q', a: '<img src="sub/image.png">' }],
        },
      ],
      ['image.png'],
      null
    );

    const card = decks[0].cards[0];
    expect(card.media).toEqual([{ path: 'image.png', name: 'image.png' }]);
    expect(card.back).toContain('<img src="image.png">');
  });

  it('leaves data:, protocol-relative and upper-case scheme srcs untouched', () => {
    const srcs = [
      'data:image/png;base64,AAAA',
      '//cdn.example.com/x.png',
      'HTTPS://example.com/y.png',
    ];
    const decks = expandCompactDeckInfo(
      [
        {
          deck: 'Deck',
          cards: srcs.map((src) => ({ q: 'Q', a: `<img src="${src}">` })),
        },
      ],
      ['x.png', 'y.png'],
      null
    );

    decks[0].cards.forEach((card, i) => {
      expect(card.media).toEqual([]);
      expect(card.back).toContain(`src="${srcs[i]}"`);
    });
  });

  it('does not throw on a stray percent in a filename', () => {
    const decks = expandCompactDeckInfo(
      [{ deck: 'Deck', cards: [{ q: 'Q', a: '<img src="100%.png">' }] }],
      ['100%.png'],
      null
    );

    expect(decks[0].cards[0].media).toEqual([
      { path: '100%.png', name: '100%.png' },
    ]);
  });
});

describe('countOfferedImagesNotUsed', () => {
  it('counts images offered to the model that no card referenced', () => {
    const decks = expandCompactDeckInfo(
      [{ deck: 'Deck', cards: [{ q: 'Q', a: '<img src="used.png">' }] }],
      ['used.png', 'skipped.png', 'also-skipped.png'],
      null
    );

    expect(
      countOfferedImagesNotUsed(decks, [
        'used.png',
        'skipped.png',
        'also-skipped.png',
      ])
    ).toBe(2);
  });

  it('ignores non-image offered files', () => {
    const decks = expandCompactDeckInfo(
      [{ deck: 'Deck', cards: [{ q: 'Q', a: 'no media' }] }],
      ['notes.pdf'],
      null
    );

    expect(countOfferedImagesNotUsed(decks, ['notes.pdf'])).toBe(0);
  });

  it('reads legacy string media without throwing (cached decks)', () => {
    const legacyDecks = [
      {
        name: 'Deck',
        image: '',
        style: null,
        id: 1,
        settings: {},
        cards: [
          {
            name: 'Q',
            back: '<img src="used.png">',
            tags: [],
            cloze: false,
            number: 0,
            enableInput: false,
            answer: '',
            media: ['used.png'],
          },
        ],
      },
    ] as unknown as DeckInfo[];

    expect(
      countOfferedImagesNotUsed(legacyDecks, ['used.png', 'skipped.png'])
    ).toBe(1);
  });
});
