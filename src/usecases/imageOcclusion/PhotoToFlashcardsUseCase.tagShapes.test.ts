import { vi, type Mock } from 'vitest';
import { PhotoToFlashcardsUseCase } from './PhotoToFlashcardsUseCase';
import type { IEventsRepository } from '../../data_layer/EventsRepository';
import { getAnthropicClient } from '../../lib/claude/ClaudeService';

vi.mock('node:fs');
vi.mock('node:child_process');

import * as nodeFs from 'node:fs';
import * as nodeChildProcess from 'node:child_process';

const mockFs = vi.mocked(nodeFs);
const mockChild = vi.mocked(nodeChildProcess);

vi.mock('../../lib/claude/ClaudeService', async () => ({
  ...(await vi.importActual<typeof import('../../lib/claude/ClaudeService')>(
    '../../lib/claude/ClaudeService'
  )),
  getAnthropicClient: vi.fn(),
}));

vi.mock('../../services/events/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../lib/claude/aiSpendGuard', async () => {
  const actual = await vi.importActual<
    typeof import('../../lib/claude/aiSpendGuard')
  >('../../lib/claude/aiSpendGuard');
  return {
    ...actual,
    withAiBudget: vi.fn(
      (_userId: number | null | undefined, run: () => Promise<unknown>) => run()
    ),
  };
});

function setupFsMocks() {
  (mockFs.mkdirSync as Mock).mockImplementation(() => undefined);
  (mockFs.existsSync as Mock).mockReturnValue(false);
  (mockFs.writeFileSync as Mock).mockImplementation(() => undefined);
  (mockFs.rmSync as Mock).mockImplementation(() => undefined);
}

function setupPythonMock() {
  const mockProcess = {
    stdout: { on: vi.fn() },
    stderr: { on: vi.fn() },
    on: vi.fn(),
  };
  (mockChild.spawn as Mock).mockReturnValue(mockProcess);
  setTimeout(() => {
    mockProcess.stdout.on.mock.calls.find(([e]) => e === 'data')?.[1](
      '/tmp/result.apkg'
    );
    mockProcess.on.mock.calls.find(([e]) => e === 'close')?.[1](0);
  }, 0);
}

function makeEventsStub(): IEventsRepository {
  return {
    insertEvents: vi.fn().mockResolvedValue(undefined),
    countByName: vi.fn().mockResolvedValue(0),
    countDistinctUsers: vi.fn().mockResolvedValue(0),
    countByNameForUser: vi.fn().mockResolvedValue(0),
    lastEventAt: vi.fn().mockResolvedValue(null),
    groupPaywallShownByVariantAndSurface: vi.fn().mockResolvedValue([]),
    groupPaywallClicksByVariant: vi.fn().mockResolvedValue([]),
    groupUploadFunnel: vi.fn().mockResolvedValue([]),
    groupUploadFunnelByOrigin: vi.fn().mockResolvedValue([]),
    groupConversionFailedByReason: vi
      .fn()
      .mockResolvedValue({ paywall: 0, empty: 0, technical: 0 }),
  };
}

const BASE_INPUT = {
  imageBase64: 'abc123',
  mediaType: 'image/jpeg' as const,
  deckName: 'Test',
  owner: 'user@example.com',
  imageDimensions: { width: 100, height: 100 },
  isPaying: true,
};

const MCQ_FIELDS = {
  options: ['Lipase', 'Amylase', 'Protease', 'Lactase'],
  correct_index: 1,
  rationale: 'Amylase hydrolyses starch.',
};

interface WrittenCard {
  name: string;
  tags: string[];
  mcq?: boolean;
}

function writtenCards(): WrittenCard[] {
  const writeCall = (
    mockFs.writeFileSync as Mock<(p: string, data: string) => void>
  ).mock.calls.find(
    ([p]) => typeof p === 'string' && p.endsWith('deck_info.json')
  );
  const payload = JSON.parse(writeCall![1]) as Array<{ cards: WrittenCard[] }>;
  return payload[0].cards;
}

const BAD_TAG_SHAPES: Array<[string, unknown, string[]]> = [
  ['a single string', 'enzymes', []],
  ['a number', 5, []],
  ['an object', { topic: 'enzymes' }, []],
  ['an array holding a number', ['enzymes', 5], ['enzymes']],
  ['an array holding an object', [{ topic: 'x' }, 'kinetics'], ['kinetics']],
  ['an array holding null', [null, 'Cell Biology'], ['cell_biology']],
];

describe('PhotoToFlashcardsUseCase with wrong-shaped tags', () => {
  const mockMessageCreate = vi.fn();

  function replyWith(cards: Record<string, unknown>[]) {
    mockMessageCreate.mockResolvedValueOnce({
      content: [
        { type: 'text', text: JSON.stringify([{ deck: 'Photo', cards }]) },
      ],
      usage: { input_tokens: 100, output_tokens: 50 },
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    (getAnthropicClient as unknown as Mock).mockReturnValue({
      messages: { create: mockMessageCreate },
    });
    setupFsMocks();
    setupPythonMock();
  });

  it.each(BAD_TAG_SHAPES)(
    'converts a generative deck whose tags are %s, keeping only string tags',
    async (_label, tags, expected) => {
      replyWith([
        { q: 'What is an enzyme?', a: 'A catalyst', tags },
        { q: 'What is ATP?', a: 'Energy currency', tags: ['energy'] },
      ]);

      const result = await new PhotoToFlashcardsUseCase(
        makeEventsStub()
      ).execute(BASE_INPUT);

      expect(result).toMatchObject({
        apkgPath: '/tmp/result.apkg',
        cardCount: 2,
      });
      expect(writtenCards().map((card) => card.tags)).toEqual([
        expected,
        ['energy'],
      ]);
    }
  );

  it.each(BAD_TAG_SHAPES)(
    'converts a verbatim deck whose tags are %s',
    async (_label, tags, expected) => {
      replyWith([
        { q: 'Which enzyme breaks down starch?', a: '', tags, ...MCQ_FIELDS },
      ]);

      const result = await new PhotoToFlashcardsUseCase(
        makeEventsStub()
      ).execute({ ...BASE_INPUT, mode: 'verbatim' });

      expect(result).toMatchObject({ cardCount: 1, mcqCount: 1 });
      expect(writtenCards()[0]).toMatchObject({ mcq: true, tags: expected });
    }
  );

  it.each(BAD_TAG_SHAPES)(
    'converts a multiple-choice deck whose tags are %s',
    async (_label, tags, expected) => {
      replyWith([
        {
          q: 'Which enzyme breaks down starch?',
          a: 'Amylase',
          tags,
          ...MCQ_FIELDS,
        },
      ]);

      const result = await new PhotoToFlashcardsUseCase(
        makeEventsStub()
      ).execute({ ...BASE_INPUT, mcqEnabled: true });

      expect(result).toMatchObject({ cardCount: 1, mcqCount: 1 });
      expect(writtenCards()[0]).toMatchObject({ mcq: true, tags: expected });
    }
  );

  it('returns the reviewable cards for a reply whose tags are a string', async () => {
    replyWith([{ q: 'What is an enzyme?', a: 'A catalyst', tags: 'enzymes' }]);

    const result = await new PhotoToFlashcardsUseCase(
      makeEventsStub()
    ).generateCards(BASE_INPUT);

    expect(result.cards).toEqual([
      { front: 'What is an enzyme?', back: 'A catalyst' },
    ]);
    expect(result.decks[0].cards[0]).not.toHaveProperty('tags');
  });
});
