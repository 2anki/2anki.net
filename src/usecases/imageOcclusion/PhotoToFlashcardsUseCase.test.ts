import { vi, type Mock } from 'vitest';
import {
  PhotoToFlashcardsUseCase,
  FREE_PHOTO_QUOTA_PER_MONTH,
  FREE_UNREAD_PHOTOS_PER_MONTH,
  buildVisionPrompt,
  buildVerbatimPrompt,
  buildHeadingDrivenVisionPrompt,
} from './PhotoToFlashcardsUseCase';
import { FreePhotoReadAllowance } from './FreePhotoReadAllowance';
import type { IEventsRepository } from '../../data_layer/EventsRepository';
import { getAnthropicClient } from '../../lib/claude/ClaudeService';
import { track } from '../../services/events/track';
import { inspect } from 'node:util';
import { PythonExitError } from '../../lib/anki/buildPythonExitError';

vi.mock('node:fs');
vi.mock('node:child_process');

import * as nodeFs from 'node:fs';
import * as nodeChildProcess from 'node:child_process';

const mockFs = vi.mocked(nodeFs);
const mockChild = vi.mocked(nodeChildProcess);

const STUB_CLAUDE_RESPONSE = `[{"deck":"My Photo","cards":[{"q":"What is photosynthesis?","a":"The process by which plants convert light into energy"},{"q":"What do plants need?","a":"Water, sunlight, and CO2"}]}]`;

vi.mock('../../lib/claude/ClaudeService', async () => ({
  ...(await vi.importActual<typeof import('../../lib/claude/ClaudeService')>(
    '../../lib/claude/ClaudeService'
  )),
  getAnthropicClient: vi.fn(),
}));

vi.mock('../../services/events/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/createAiCreditReaders', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../services/events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import {
  AiCreditsExhaustedError,
  resetAiSpendClaims,
} from '../../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../../lib/claude/aiCredits/inflightReservations';
import {
  aiBudgetEdge,
  resetAiBudgetEdge,
  spendEveryCredit,
} from '../../test/fakes/aiBudgetEdge';

function setupFsMocks() {
  (mockFs.mkdirSync as Mock).mockImplementation(() => undefined);
  (mockFs.existsSync as Mock).mockReturnValue(false);
  (
    mockFs.writeFileSync as Mock<(p: string, data: string) => void>
  ).mockImplementation(() => undefined);
  (mockFs.rmSync as Mock).mockImplementation(() => undefined);
}

function setupPythonMock(apkgPath = '/tmp/result.apkg') {
  const mockProcess = {
    stdout: { on: vi.fn() },
    stderr: { on: vi.fn() },
    on: vi.fn(),
  };
  (mockChild.spawn as Mock).mockReturnValue(mockProcess);

  setTimeout(() => {
    const stdoutHandler = mockProcess.stdout.on.mock.calls.find(
      ([e]) => e === 'data'
    )?.[1];
    stdoutHandler?.(apkgPath);
    const closeHandler = mockProcess.on.mock.calls.find(
      ([e]) => e === 'close'
    )?.[1];
    closeHandler?.(0);
  }, 0);

  return mockProcess;
}

function makeEventsStub(usedThisMonth = 0): IEventsRepository {
  return {
    insertEvents: vi.fn().mockResolvedValue(undefined),
    countByName: vi.fn().mockResolvedValue(0),
    countDistinctUsers: vi.fn().mockResolvedValue(0),
    countByNameForUser: vi.fn().mockResolvedValue(usedThisMonth),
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
};

describe('PhotoToFlashcardsUseCase', () => {
  const mockMessageCreate = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    resetAiSpendClaims();
    resetInflightReservations();
    resetAiBudgetEdge();
    (getAnthropicClient as unknown as Mock).mockReturnValue({
      messages: { create: mockMessageCreate },
    });
    mockMessageCreate.mockResolvedValue({
      content: [{ type: 'text', text: STUB_CLAUDE_RESPONSE }],
      usage: { input_tokens: 100, output_tokens: 50 },
    });
    setupFsMocks();
    setupPythonMock();
  });

  describe('AI budget reservation guard', () => {
    it('refuses the vision call for a user with no credits left', async () => {
      const events = makeEventsStub(0);
      spendEveryCredit();
      const useCase = new PhotoToFlashcardsUseCase(events);

      await expect(
        useCase.execute({ ...BASE_INPUT, owner: '7', isPaying: true })
      ).rejects.toBeInstanceOf(AiCreditsExhaustedError);
      expect(mockMessageCreate).not.toHaveBeenCalled();
      expect(aiBudgetEdge.balanceReads).toBe(1);
    });

    it('reads the balance and runs the vision call for a user with credits left', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub(0));

      const result = await useCase.execute({
        ...BASE_INPUT,
        owner: '7',
        isPaying: true,
      });

      expect(result.cardCount).toBe(2);
      expect(mockMessageCreate).toHaveBeenCalledTimes(1);
      expect(aiBudgetEdge.balanceReads).toBe(1);
    });
  });

  describe('free quota', () => {
    it('blocks a free user at the monthly limit with status 429', async () => {
      const events = makeEventsStub(FREE_PHOTO_QUOTA_PER_MONTH);
      const useCase = new PhotoToFlashcardsUseCase(events);
      await expect(
        useCase.execute({ ...BASE_INPUT, isPaying: false })
      ).rejects.toMatchObject({
        status: 429,
        used: FREE_PHOTO_QUOTA_PER_MONTH,
        limit: FREE_PHOTO_QUOTA_PER_MONTH,
      });
      expect(mockMessageCreate).not.toHaveBeenCalled();
    });

    // The surface is an analytics label only: a native free user meets the
    // same monthly photo quota as a web one, and a native paying user skips it.
    it.each(['photo_to_deck_ios', 'photo_to_deck_macos'])(
      'applies the same free quota to the %s surface',
      async (usageSurface) => {
        const events = makeEventsStub(FREE_PHOTO_QUOTA_PER_MONTH);
        const useCase = new PhotoToFlashcardsUseCase(events);
        await expect(
          useCase.execute({ ...BASE_INPUT, isPaying: false, usageSurface })
        ).rejects.toMatchObject({ status: 429 });
        expect(mockMessageCreate).not.toHaveBeenCalled();
      }
    );

    it.each(['photo_to_deck_ios', 'photo_to_deck_macos'])(
      'skips the quota for a paying user on the %s surface',
      async (usageSurface) => {
        const events = makeEventsStub(FREE_PHOTO_QUOTA_PER_MONTH * 10);
        const useCase = new PhotoToFlashcardsUseCase(events);
        const result = await useCase.execute({
          ...BASE_INPUT,
          isPaying: true,
          usageSurface,
        });
        expect(result.cardCount).toBe(2);
        expect(events.countByNameForUser).not.toHaveBeenCalled();
      }
    );

    it('names the AI-credit path in the quota message, never "unlimited"', async () => {
      const events = makeEventsStub(FREE_PHOTO_QUOTA_PER_MONTH);
      const useCase = new PhotoToFlashcardsUseCase(events);
      const error = (await useCase
        .execute({ ...BASE_INPUT, isPaying: false })
        .catch((e) => e)) as Error;
      expect(error.message).toBe(
        "Free plan is 5 photos per month. You've used 5. Paid plans include AI credits for more."
      );
      expect(error.message).not.toMatch(/unlimited/i);
    });

    it('lets a free user through when under the limit', async () => {
      const events = makeEventsStub(FREE_PHOTO_QUOTA_PER_MONTH - 1);
      const useCase = new PhotoToFlashcardsUseCase(events);
      const result = await useCase.execute({ ...BASE_INPUT, isPaying: false });
      expect(result.cardCount).toBe(2);
    });

    it('skips the count check entirely for paying users', async () => {
      const events = makeEventsStub(FREE_PHOTO_QUOTA_PER_MONTH * 10);
      const useCase = new PhotoToFlashcardsUseCase(events);
      const result = await useCase.execute({ ...BASE_INPUT, isPaying: true });
      expect(result.cardCount).toBe(2);
      expect(events.countByNameForUser).not.toHaveBeenCalled();
    });

    it('tracks a vision_photo_converted event on success', async () => {
      const events = makeEventsStub(0);
      const useCase = new PhotoToFlashcardsUseCase(events);
      await useCase.execute({ ...BASE_INPUT, isPaying: false });
      expect(track).toHaveBeenCalledWith(
        'vision_photo_converted',
        expect.objectContaining({
          props: expect.objectContaining({ card_count: 2 }),
        })
      );
    });

    // Without this the only way to ask which client drove a photo conversion
    // was to join vision_photo_converted to ai_usage_recorded, which nobody
    // did - so 95% of usage sat under a default that read like a real surface.
    it('names the calling surface on the conversion event', async () => {
      const events = makeEventsStub(0);
      const useCase = new PhotoToFlashcardsUseCase(events);
      await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        usageSurface: 'photo_to_deck_web',
      });
      expect(track).toHaveBeenCalledWith(
        'vision_photo_converted',
        expect.objectContaining({
          props: expect.objectContaining({ surface: 'photo_to_deck_web' }),
        })
      );
    });
  });

  describe('free unread photos', () => {
    const UNREAD_EVENT = 'vision_photo_unread';
    const NO_CARDS_REPLY = {
      content: [{ type: 'text', text: '[]' }],
      usage: { input_tokens: 100, output_tokens: 5 },
    };

    function eventsWithStoredUnread(storedUnread: number): IEventsRepository {
      const events = makeEventsStub(0);
      (events.countByNameForUser as Mock).mockImplementation(
        async (name: string) => (name === UNREAD_EVENT ? storedUnread : 0)
      );
      return events;
    }

    function useCaseWith(events: IEventsRepository) {
      return new PhotoToFlashcardsUseCase(
        events,
        undefined,
        new FreePhotoReadAllowance(FREE_PHOTO_QUOTA_PER_MONTH),
        new FreePhotoReadAllowance(FREE_UNREAD_PHOTOS_PER_MONTH)
      );
    }

    it('refuses a fresh process the next photo once the stored unread count is at the limit', async () => {
      const events = eventsWithStoredUnread(FREE_UNREAD_PHOTOS_PER_MONTH);

      const error = await useCaseWith(events)
        .execute({ ...BASE_INPUT, owner: '7', isPaying: false })
        .catch((e: unknown) => e);

      expect(error).toMatchObject({
        status: 429,
        code: 'photo_attempts_limited',
        used: FREE_UNREAD_PHOTOS_PER_MONTH,
        limit: FREE_UNREAD_PHOTOS_PER_MONTH,
      });
      expect((error as Error).message).toBe(
        "Free plan allows 25 tries a month on photos we can't read, and they're used up. Paid plans include AI credits for more."
      );
      expect(mockMessageCreate).not.toHaveBeenCalled();
      expect(events.countByNameForUser).toHaveBeenCalledWith(
        UNREAD_EVENT,
        expect.any(Date),
        7,
        null
      );
    });

    it('counts a signed-out owner by its anonymous id', async () => {
      const events = eventsWithStoredUnread(FREE_UNREAD_PHOTOS_PER_MONTH);

      await useCaseWith(events)
        .execute({ ...BASE_INPUT, owner: 'anon-abc', isPaying: false })
        .catch(() => undefined);

      expect(events.countByNameForUser).toHaveBeenCalledWith(
        UNREAD_EVENT,
        expect.any(Date),
        null,
        'anon-abc'
      );
    });

    it('lets the photo through while the stored count is under the limit', async () => {
      const events = eventsWithStoredUnread(FREE_UNREAD_PHOTOS_PER_MONTH - 1);

      const result = await useCaseWith(events).execute({
        ...BASE_INPUT,
        owner: '7',
        isPaying: false,
      });

      expect(result.cardCount).toBe(2);
    });

    it('falls back to this process count when the stored count cannot be read', async () => {
      const events = makeEventsStub(0);
      (events.countByNameForUser as Mock).mockImplementation(
        async (name: string) => {
          if (name === UNREAD_EVENT) throw new Error('database down');
          return 0;
        }
      );
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);

      const result = await useCaseWith(events).execute({
        ...BASE_INPUT,
        owner: '7',
        isPaying: false,
      });

      expect(result.cardCount).toBe(2);
      expect(warn).toHaveBeenCalledWith('[photo] unread photo count failed', {
        name: 'Error',
      });
      warn.mockRestore();
    });

    it('records a free photo that was read but gave no cards', async () => {
      mockMessageCreate.mockResolvedValue(NO_CARDS_REPLY);

      await expect(
        useCaseWith(eventsWithStoredUnread(0)).execute({
          ...BASE_INPUT,
          owner: '7',
          isPaying: false,
          usageSurface: 'photo_to_deck_ios',
        })
      ).rejects.toMatchObject({ status: 422 });

      expect(track).toHaveBeenCalledWith(UNREAD_EVENT, {
        userId: 7,
        anonymousId: null,
        props: { surface: 'photo_to_deck_ios', reason: 'no_cards_generated' },
      });
    });

    it('records nothing for a photo that became a deck', async () => {
      await useCaseWith(eventsWithStoredUnread(0)).execute({
        ...BASE_INPUT,
        owner: '7',
        isPaying: false,
      });

      expect(track).not.toHaveBeenCalledWith(UNREAD_EVENT, expect.anything());
    });

    it('neither counts nor records unread photos for a paying account', async () => {
      mockMessageCreate.mockResolvedValue(NO_CARDS_REPLY);
      const events = eventsWithStoredUnread(FREE_UNREAD_PHOTOS_PER_MONTH);

      await expect(
        useCaseWith(events).execute({
          ...BASE_INPUT,
          owner: '7',
          isPaying: true,
        })
      ).rejects.toMatchObject({ status: 422 });

      expect(events.countByNameForUser).not.toHaveBeenCalled();
      expect(track).not.toHaveBeenCalledWith(UNREAD_EVENT, expect.anything());
    });
  });

  describe('token ceiling', () => {
    it('throws 413 when estimated tokens exceed the ceiling', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await expect(
        useCase.execute({
          ...BASE_INPUT,
          isPaying: true,
          tokenCeilingOverride: 1,
        })
      ).rejects.toMatchObject({
        status: 413,
        message: 'Photo is too large. Try a smaller or lower-resolution image.',
      });
      expect(mockMessageCreate).not.toHaveBeenCalled();
    });
  });

  describe('card extraction', () => {
    it('returns the correct card count from Claude response', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      const result = await useCase.execute({ ...BASE_INPUT, isPaying: true });
      expect(result.cardCount).toBe(2);
    });

    it('returns an apkg file path ending in .apkg', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      const result = await useCase.execute({ ...BASE_INPUT, isPaying: true });
      expect(result.apkgPath).toMatch(/\.apkg$/);
    });

    it('calls Claude Vision API with base64 image block', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({ ...BASE_INPUT, isPaying: true });
      expect(mockMessageCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: expect.arrayContaining([
            expect.objectContaining({
              content: expect.arrayContaining([
                expect.objectContaining({
                  type: 'image',
                  source: expect.objectContaining({
                    type: 'base64',
                    data: 'abc123',
                  }),
                }),
              ]),
            }),
          ]),
        })
      );
    });
  });

  describe('max_tokens truncation retry', () => {
    const TRUNCATED_RESPONSE = STUB_CLAUDE_RESPONSE.slice(0, 40);

    it('retries once with a higher max_tokens and succeeds on a complete response', async () => {
      mockMessageCreate
        .mockResolvedValueOnce({
          stop_reason: 'max_tokens',
          content: [{ type: 'text', text: TRUNCATED_RESPONSE }],
          usage: { input_tokens: 100, output_tokens: 4096 },
        })
        .mockResolvedValueOnce({
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: STUB_CLAUDE_RESPONSE }],
          usage: { input_tokens: 100, output_tokens: 200 },
        });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      const result = await useCase.execute({ ...BASE_INPUT, isPaying: true });
      expect(result.cardCount).toBe(2);
      expect(mockMessageCreate).toHaveBeenCalledTimes(2);
      expect(mockMessageCreate.mock.calls[0][0].max_tokens).toBe(8192);
      expect(mockMessageCreate.mock.calls[1][0].max_tokens).toBe(16384);
    });

    it('throws 422 when the retry is also truncated mid-JSON', async () => {
      mockMessageCreate.mockResolvedValue({
        stop_reason: 'max_tokens',
        content: [{ type: 'text', text: TRUNCATED_RESPONSE }],
        usage: { input_tokens: 100, output_tokens: 8192 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await expect(
        useCase.execute({ ...BASE_INPUT, isPaying: true })
      ).rejects.toMatchObject({
        status: 422,
        message:
          "Couldn't read the cards from this photo. Try a clearer or less dense image.",
      });
      expect(mockMessageCreate).toHaveBeenCalledTimes(2);
    });
  });

  describe('tag plumbing', () => {
    it('writes tags from Claude Vision response into deck_info.json', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [
          {
            type: 'text',
            text: JSON.stringify([
              {
                deck: 'Tagged Photo',
                cards: [
                  {
                    q: 'What is an enzyme?',
                    a: 'A catalyst',
                    tags: ['enzymes', 'biochemistry'],
                  },
                  { q: 'What is ATP?', a: 'Energy currency' },
                ],
              },
            ]),
          },
        ],
        usage: { input_tokens: 100, output_tokens: 50 },
      });

      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({ ...BASE_INPUT, isPaying: true });

      const writeCall = (
        mockFs.writeFileSync as Mock<(p: string, data: string) => void>
      ).mock.calls.find(
        ([p]) => typeof p === 'string' && p.endsWith('deck_info.json')
      );
      expect(writeCall).toBeDefined();
      const payload = JSON.parse(writeCall![1] as string) as Array<{
        cards: Array<{ tags: string[] }>;
      }>;
      expect(payload[0].cards[0].tags).toEqual(['enzymes', 'biochemistry']);
      expect(payload[0].cards[1].tags).toEqual([]);
    });

    it('normalizes malformed tags from Claude Vision response', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [
          {
            type: 'text',
            text: JSON.stringify([
              {
                deck: 'Tagged Photo',
                cards: [
                  { q: 'Q', a: 'A', tags: ['Cell Biology', 'KINETICS!'] },
                ],
              },
            ]),
          },
        ],
        usage: { input_tokens: 100, output_tokens: 50 },
      });

      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({ ...BASE_INPUT, isPaying: true });

      const writeCall = (
        mockFs.writeFileSync as Mock<(p: string, data: string) => void>
      ).mock.calls.find(
        ([p]) => typeof p === 'string' && p.endsWith('deck_info.json')
      );
      const payload = JSON.parse(writeCall![1] as string) as Array<{
        cards: Array<{ tags: string[] }>;
      }>;
      expect(payload[0].cards[0].tags).toEqual(['cell_biology', 'kinetics']);
    });
  });

  describe('source image media bundling', () => {
    it('writes the source image bytes to workspaceDir', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({ ...BASE_INPUT, isPaying: true });

      const imageWriteCall = (
        mockFs.writeFileSync as Mock<(p: string, data: string) => void>
      ).mock.calls.find(
        ([p]: [string, string]) =>
          typeof p === 'string' && !p.endsWith('deck_info.json')
      );
      expect(imageWriteCall).toBeDefined();
      const writtenBytes = imageWriteCall![1];
      expect(Buffer.isBuffer(writtenBytes)).toBe(true);
      expect(writtenBytes).toEqual(Buffer.from('abc123', 'base64'));
    });

    it('sets media on every card in deck_info.json', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({ ...BASE_INPUT, isPaying: true });

      const writeCall = (
        mockFs.writeFileSync as Mock<(p: string, data: string) => void>
      ).mock.calls.find(
        ([p]: [string, string]) =>
          typeof p === 'string' && p.endsWith('deck_info.json')
      );
      expect(writeCall).toBeDefined();
      const payload = JSON.parse(writeCall![1] as string) as Array<{
        cards: Array<{ media: string[]; back: string }>;
      }>;
      for (const card of payload[0].cards) {
        expect(card.media).toHaveLength(1);
        expect(card.media[0]).toMatch(/^source-[0-9a-f-]+\.jpg$/);
      }
    });

    it('appends the source image tag to each card back', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({ ...BASE_INPUT, isPaying: true });

      const writeCall = (
        mockFs.writeFileSync as Mock<(p: string, data: string) => void>
      ).mock.calls.find(
        ([p]: [string, string]) =>
          typeof p === 'string' && p.endsWith('deck_info.json')
      );
      const payload = JSON.parse(writeCall![1] as string) as Array<{
        cards: Array<{ media: string[]; back: string }>;
      }>;
      for (const card of payload[0].cards) {
        expect(card.back).toContain('<img src="');
        expect(card.back).toContain('style="max-width:100%;height:auto;"');
      }
    });

    it('uses the correct extension for png media type', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({
        ...BASE_INPUT,
        mediaType: 'image/png',
        isPaying: true,
      });

      const writeCall = (
        mockFs.writeFileSync as Mock<(p: string, data: string) => void>
      ).mock.calls.find(
        ([p]: [string, string]) =>
          typeof p === 'string' && p.endsWith('deck_info.json')
      );
      const payload = JSON.parse(writeCall![1] as string) as Array<{
        cards: Array<{ media: string[] }>;
      }>;
      expect(payload[0].cards[0].media[0]).toMatch(/\.png$/);
    });

    describe('includeSourceImage: false', () => {
      it('does not write the source image file to disk', async () => {
        const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
        await useCase.execute({
          ...BASE_INPUT,
          isPaying: true,
          includeSourceImage: false,
        });

        const imageWriteCall = (
          mockFs.writeFileSync as Mock<(p: string, data: string) => void>
        ).mock.calls.find(
          ([p]: [string, string]) =>
            typeof p === 'string' && !p.endsWith('deck_info.json')
        );
        expect(imageWriteCall).toBeUndefined();
      });

      it('sets media to empty array on every card in deck_info.json', async () => {
        const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
        await useCase.execute({
          ...BASE_INPUT,
          isPaying: true,
          includeSourceImage: false,
        });

        const writeCall = (
          mockFs.writeFileSync as Mock<(p: string, data: string) => void>
        ).mock.calls.find(
          ([p]: [string, string]) =>
            typeof p === 'string' && p.endsWith('deck_info.json')
        );
        expect(writeCall).toBeDefined();
        const payload = JSON.parse(writeCall![1] as string) as Array<{
          cards: Array<{ media: string[]; back: string }>;
        }>;
        for (const card of payload[0].cards) {
          expect(card.media).toEqual([]);
          expect(card.back).not.toContain('<img src=');
        }
      });
    });
  });

  describe('vision prompt', () => {
    it('requests 1–3 topic tags per card', () => {
      expect(buildVisionPrompt('balanced')).toMatch(/tag/i);
    });
  });

  describe('Anki math conventions in prompts', () => {
    it('buildVisionPrompt contains the inline math delimiter \\(...\\)', () => {
      expect(buildVisionPrompt('balanced')).toContain('\\(...\\)');
    });

    it('buildVisionPrompt contains the display math delimiter \\[...\\]', () => {
      expect(buildVisionPrompt('balanced')).toContain('\\[...\\]');
    });

    it('buildVisionPrompt forbids $...$ delimiter', () => {
      expect(buildVisionPrompt('balanced')).toMatch(/NEVER\s+\$\.\.\.\$/);
    });

    it('buildVisionPrompt forbids $$...$$ delimiter', () => {
      expect(buildVisionPrompt('balanced')).toMatch(/NEVER\s+\$\$\.\.\.\$\$/);
    });

    it('buildVisionPrompt includes a chemistry example using \\ce{}', () => {
      expect(buildVisionPrompt('balanced')).toContain('\\ce{');
    });

    it('buildVerbatimPrompt contains the inline math delimiter \\(...\\)', () => {
      expect(buildVerbatimPrompt()).toContain('\\(...\\)');
    });

    it('buildVerbatimPrompt contains the display math delimiter \\[...\\]', () => {
      expect(buildVerbatimPrompt()).toContain('\\[...\\]');
    });

    it('buildVerbatimPrompt forbids $...$ delimiter', () => {
      expect(buildVerbatimPrompt()).toMatch(/NEVER\s+\$\.\.\.\$/);
    });

    it('buildVerbatimPrompt forbids $$...$$ delimiter', () => {
      expect(buildVerbatimPrompt()).toMatch(/NEVER\s+\$\$\.\.\.\$\$/);
    });

    it('buildVerbatimPrompt includes a chemistry example using \\ce{}', () => {
      expect(buildVerbatimPrompt()).toContain('\\ce{');
    });
  });

  describe('density control', () => {
    it('uses the balanced rule line when no density is provided', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({ ...BASE_INPUT, isPaying: true });
      const [callArgs] = mockMessageCreate.mock.calls[0];
      const text = (
        callArgs.messages[0].content as Array<{ type: string; text?: string }>
      ).find((b) => b.type === 'text')?.text;
      expect(text).toContain('6 to 10 cards');
    });

    it.each([
      ['sparse', '3 to 5 cards'],
      ['balanced', '6 to 10 cards'],
      ['dense', '12 to 20 cards'],
    ] as const)(
      'passes the %s rule line to Claude',
      async (density, expectedSnippet) => {
        const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
        await useCase.execute({ ...BASE_INPUT, isPaying: true, density });
        const [callArgs] = mockMessageCreate.mock.calls[0];
        const text = (
          callArgs.messages[0].content as Array<{ type: string; text?: string }>
        ).find((b) => b.type === 'text')?.text;
        expect(text).toContain(expectedSnippet);
      }
    );

    it('buildVisionPrompt returns distinct text per tier', () => {
      const sparse = buildVisionPrompt('sparse');
      const balanced = buildVisionPrompt('balanced');
      const dense = buildVisionPrompt('dense');
      expect(sparse).not.toEqual(balanced);
      expect(balanced).not.toEqual(dense);
      expect(sparse).toContain('3 to 5');
      expect(dense).toContain('12 to 20');
    });
  });

  describe('verbatim mode', () => {
    it('buildVerbatimPrompt contains the verbatim contract text', () => {
      const prompt = buildVerbatimPrompt();
      expect(prompt).toContain('exactly as written');
      expect(prompt).toContain('Do not paraphrase');
      expect(prompt).toContain('[illegible]');
    });

    it('buildVerbatimPrompt is distinct from buildVisionPrompt', () => {
      expect(buildVerbatimPrompt()).not.toEqual(buildVisionPrompt('balanced'));
    });

    it('sends the verbatim prompt to Claude when mode is verbatim', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        mode: 'verbatim',
      });
      const [callArgs] = mockMessageCreate.mock.calls[0];
      const text = (
        callArgs.messages[0].content as Array<{ type: string; text?: string }>
      ).find((b) => b.type === 'text')?.text;
      expect(text).toContain('exactly as written');
      expect(text).not.toContain('6 to 10 cards');
    });

    it('sends the generative prompt when mode is generative', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        mode: 'generative',
      });
      const [callArgs] = mockMessageCreate.mock.calls[0];
      const text = (
        callArgs.messages[0].content as Array<{ type: string; text?: string }>
      ).find((b) => b.type === 'text')?.text;
      expect(text).toContain('6 to 10 cards');
      expect(text).not.toContain('exactly as written');
    });

    it('tracks source_mode: verbatim in the analytics event', async () => {
      const events = makeEventsStub(0);
      const useCase = new PhotoToFlashcardsUseCase(events);
      await useCase.execute({
        ...BASE_INPUT,
        isPaying: false,
        mode: 'verbatim',
      });
      expect(track).toHaveBeenCalledWith(
        'vision_photo_converted',
        expect.objectContaining({
          props: expect.objectContaining({ source_mode: 'verbatim' }),
        })
      );
    });

    it('tracks source_mode: generative when mode is absent', async () => {
      const events = makeEventsStub(0);
      const useCase = new PhotoToFlashcardsUseCase(events);
      await useCase.execute({ ...BASE_INPUT, isPaying: false });
      expect(track).toHaveBeenCalledWith(
        'vision_photo_converted',
        expect.objectContaining({
          props: expect.objectContaining({ source_mode: 'generative' }),
        })
      );
    });

    describe('hierarchy preservation', () => {
      it('buildVerbatimPrompt instructs Claude to use nested ul/li HTML for hierarchical content', () => {
        const prompt = buildVerbatimPrompt();
        expect(prompt).toContain('<ul>');
        expect(prompt).toContain('<li>');
      });

      it('buildVerbatimPrompt instructs Claude not to flatten nested items with > separators', () => {
        const prompt = buildVerbatimPrompt();
        expect(prompt).toContain('Do not flatten');
        expect(prompt).toContain('hierarchy');
      });

      it('buildVerbatimPrompt instructs Claude to keep single-line sources as plain text', () => {
        const prompt = buildVerbatimPrompt();
        expect(prompt).toContain('no visible hierarchy');
      });

      it('sends verbatim prompt with hierarchy instructions to Claude when mode is verbatim', async () => {
        const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
        await useCase.execute({
          ...BASE_INPUT,
          isPaying: true,
          mode: 'verbatim',
        });
        const [callArgs] = mockMessageCreate.mock.calls[0];
        const text = (
          callArgs.messages[0].content as Array<{ type: string; text?: string }>
        ).find((b) => b.type === 'text')?.text;
        expect(text).toContain('<ul>');
        expect(text).toContain('<li>');
        expect(text).toContain('hierarchy');
      });
    });
  });

  describe('heading-driven card style', () => {
    it('buildHeadingDrivenVisionPrompt contains slide-title detection instruction', () => {
      const prompt = buildHeadingDrivenVisionPrompt();
      expect(prompt).toMatch(/slide|heading|title/i);
    });

    it('buildHeadingDrivenVisionPrompt is distinct from buildVisionPrompt', () => {
      expect(buildHeadingDrivenVisionPrompt()).not.toEqual(
        buildVisionPrompt('balanced')
      );
    });

    it('buildHeadingDrivenVisionPrompt is distinct from buildVerbatimPrompt', () => {
      expect(buildHeadingDrivenVisionPrompt()).not.toEqual(
        buildVerbatimPrompt()
      );
    });

    it('sends the heading-driven prompt to Claude when cardStyle is heading-driven', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        cardStyle: 'heading-driven',
      });
      const [callArgs] = mockMessageCreate.mock.calls[0];
      const text = (
        callArgs.messages[0].content as Array<{ type: string; text?: string }>
      ).find((b) => b.type === 'text')?.text;
      expect(text).toMatch(/slide|heading|title/i);
      expect(text).not.toContain('6 to 10 cards');
      expect(text).not.toContain('exactly as written');
    });

    it('tracks card_style: heading-driven in the analytics event', async () => {
      const events = makeEventsStub(0);
      const useCase = new PhotoToFlashcardsUseCase(events);
      await useCase.execute({
        ...BASE_INPUT,
        isPaying: false,
        cardStyle: 'heading-driven',
      });
      expect(track).toHaveBeenCalledWith(
        'vision_photo_converted',
        expect.objectContaining({
          props: expect.objectContaining({ card_style: 'heading-driven' }),
        })
      );
    });

    it('tracks card_style: generative when cardStyle is absent', async () => {
      const events = makeEventsStub(0);
      const useCase = new PhotoToFlashcardsUseCase(events);
      await useCase.execute({ ...BASE_INPUT, isPaying: false });
      expect(track).toHaveBeenCalledWith(
        'vision_photo_converted',
        expect.objectContaining({
          props: expect.objectContaining({ card_style: 'generative' }),
        })
      );
    });

    it('tracks the requested density in the analytics event', async () => {
      const events = makeEventsStub(0);
      const useCase = new PhotoToFlashcardsUseCase(events);
      await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        density: 'dense',
      });
      expect(track).toHaveBeenCalledWith(
        'vision_photo_converted',
        expect.objectContaining({
          props: expect.objectContaining({ density: 'dense' }),
        })
      );
    });

    it('tracks density: balanced when density is absent', async () => {
      const events = makeEventsStub(0);
      const useCase = new PhotoToFlashcardsUseCase(events);
      await useCase.execute({ ...BASE_INPUT, isPaying: false });
      expect(track).toHaveBeenCalledWith(
        'vision_photo_converted',
        expect.objectContaining({
          props: expect.objectContaining({ density: 'balanced' }),
        })
      );
    });
  });

  describe('MCQ emission', () => {
    const MCQ_RESPONSE = JSON.stringify([
      {
        deck: 'Quiz',
        cards: [
          {
            q: 'Which enzyme breaks down starch?',
            a: 'Amylase',
            options: ['Lipase', 'Amylase', 'Protease', 'Lactase'],
            correct_index: 1,
            rationale: 'Amylase hydrolyses starch into maltose.',
          },
          { q: 'Plain question?', a: 'Plain answer' },
        ],
      },
    ]);

    const MALFORMED_MCQ_RESPONSE = JSON.stringify([
      {
        deck: 'Quiz',
        cards: [
          {
            q: 'Three options?',
            a: 'Wrong',
            options: ['A', 'B', 'C'],
            correct_index: 0,
          },
          {
            q: 'Missing correct?',
            a: 'Wrong',
            options: ['A', 'B', 'C', 'D'],
          },
          {
            q: 'Out of range?',
            a: 'Wrong',
            options: ['A', 'B', 'C', 'D'],
            correct_index: 9,
          },
          {
            q: 'Good one?',
            a: 'Right',
            options: ['A', 'B', 'C', 'D'],
            correct_index: 2,
            rationale: 'Because.',
          },
        ],
      },
    ]);

    function readDeckPayload(): Array<{
      cards: Array<{
        mcq?: boolean;
        options?: string[];
        correctIndices?: number[];
        back?: string;
        name?: string;
      }>;
    }> {
      const writeCall = (
        mockFs.writeFileSync as Mock<(p: string, data: string) => void>
      ).mock.calls.find(
        ([p]) =>
          typeof p === 'string' && (p as string).endsWith('deck_info.json')
      );
      return JSON.parse(writeCall![1] as string);
    }

    it('emits mcq:true with options and correctIndices when mcqEnabled and user pays', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: MCQ_RESPONSE }],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      const result = await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        mcqEnabled: true,
      });
      const payload = readDeckPayload();
      const mcqCard = payload[0].cards[0];
      expect(mcqCard.mcq).toBe(true);
      expect(mcqCard.options).toEqual([
        'Lipase',
        'Amylase',
        'Protease',
        'Lactase',
      ]);
      expect(mcqCard.correctIndices).toEqual([1]);
      expect(mcqCard.back).toContain('Amylase hydrolyses');
      expect(payload[0].cards[1].mcq).toBeFalsy();
      expect(result.mcqCount).toBe(1);
      expect(result.mcqSkippedCount).toBe(0);
    });

    it('drops malformed MCQs to basic and increments mcqSkippedCount', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: MALFORMED_MCQ_RESPONSE }],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      const result = await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        mcqEnabled: true,
      });
      const payload = readDeckPayload();
      expect(payload[0].cards).toHaveLength(4);
      expect(payload[0].cards[0].mcq).toBeFalsy();
      expect(payload[0].cards[1].mcq).toBeFalsy();
      expect(payload[0].cards[2].mcq).toBeFalsy();
      expect(payload[0].cards[3].mcq).toBe(true);
      expect(result.mcqCount).toBe(1);
      expect(result.mcqSkippedCount).toBe(3);
    });

    const FOUR_OPTIONS = '["Oslo","Bergen","Trondheim","Stavanger"]';
    const WRONG_MCQ_SHAPES: [string, string][] = [
      ['options as a string', `"options":"Oslo, Bergen","correct_index":0`],
      [
        'options as an object',
        `"options":{"0":"Oslo","1":"Bergen","2":"Trondheim","3":"Stavanger"},"correct_index":0`,
      ],
      ['options null', `"options":null,"correct_index":0`],
      ['options empty', `"options":[],"correct_index":0`],
      [
        'five options',
        `"options":["Oslo","Bergen","Trondheim","Stavanger","Bodo"],"correct_index":0`,
      ],
      [
        'a number among the options',
        `"options":["Oslo",2,"Trondheim","Stavanger"],"correct_index":0`,
      ],
      [
        'null among the options',
        `"options":["Oslo",null,"Trondheim","Stavanger"],"correct_index":0`,
      ],
      [
        'an object among the options',
        `"options":["Oslo",{"text":"Bergen"},"Trondheim","Stavanger"],"correct_index":0`,
      ],
      [
        'a blank option',
        `"options":["Oslo","  ","Trondheim","Stavanger"],"correct_index":0`,
      ],
      [
        'correct_index past the last option',
        `"options":${FOUR_OPTIONS},"correct_index":4`,
      ],
      [
        'a negative correct_index',
        `"options":${FOUR_OPTIONS},"correct_index":-1`,
      ],
      [
        'a fractional correct_index',
        `"options":${FOUR_OPTIONS},"correct_index":1.5`,
      ],
      [
        'correct_index overflowing to Infinity',
        `"options":${FOUR_OPTIONS},"correct_index":1e400`,
      ],
      [
        'correct_index as a digit string',
        `"options":${FOUR_OPTIONS},"correct_index":"1"`,
      ],
      [
        'correct_index as a letter key',
        `"options":${FOUR_OPTIONS},"correct_index":"B"`,
      ],
      [
        'correct_index as a boolean',
        `"options":${FOUR_OPTIONS},"correct_index":true`,
      ],
      ['correct_index null', `"options":${FOUR_OPTIONS},"correct_index":null`],
      ['no correct_index', `"options":${FOUR_OPTIONS}`],
      ['correct_index with no options', `"correct_index":0`],
      [
        'an answer key not among the options',
        `"options":${FOUR_OPTIONS},"answer":"E"`,
      ],
      [
        'correct_index only under an own __proto__ key',
        `"options":${FOUR_OPTIONS},"__proto__":{"correct_index":0}`,
      ],
      [
        'options only under an own __proto__ key',
        `"options":{"__proto__":${FOUR_OPTIONS}},"correct_index":0`,
      ],
    ];
    const PHOTO_MODES: [string, Record<string, unknown>][] = [
      ['generative with MCQ on', { mcqEnabled: true }],
      ['verbatim', { mode: 'verbatim' }],
    ];

    describe.each(PHOTO_MODES)('%s', (_modeLabel, modeInput) => {
      it.each(WRONG_MCQ_SHAPES)(
        'turns an MCQ with %s into a plain card with no options and counts it as skipped',
        async (_label, fields) => {
          const cards = JSON.parse(
            `[{"q":"Capital of Norway?","a":"Oslo",${fields}},{"q":"Largest Nordic city?","options":${FOUR_OPTIONS},"correct_index":0}]`
          );
          mockMessageCreate.mockResolvedValueOnce({
            content: [
              {
                type: 'text',
                text: JSON.stringify([{ deck: 'Capitals', cards }]),
              },
            ],
            usage: { input_tokens: 100, output_tokens: 50 },
          });
          const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());

          const result = await useCase.execute({
            ...BASE_INPUT,
            isPaying: true,
            includeSourceImage: false,
            ...modeInput,
          });

          const [wrongCard, validCard] = readDeckPayload()[0].cards;
          expect(wrongCard).toMatchObject({
            name: 'Capital of Norway?',
            back: 'Oslo',
            cloze: false,
          });
          expect(wrongCard.mcq).toBeUndefined();
          expect(wrongCard.options).toBeUndefined();
          expect(wrongCard.correctIndices).toBeUndefined();
          expect(validCard).toMatchObject({
            mcq: true,
            options: ['Oslo', 'Bergen', 'Trondheim', 'Stavanger'],
            correctIndices: [0],
          });
          expect(result.mcqCount).toBe(1);
          expect(result.mcqSkippedCount).toBe(1);
          expect(({} as Record<string, unknown>).correct_index).toBeUndefined();
        }
      );
    });

    it('does not emit MCQ when mcqEnabled is false, even for paying users', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: MCQ_RESPONSE }],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      const result = await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        mcqEnabled: false,
      });
      const payload = readDeckPayload();
      expect(payload[0].cards[0].mcq).toBeFalsy();
      expect(result.mcqCount).toBe(0);
      expect(result.mcqSkippedCount).toBe(0);
    });

    it('does not emit MCQ when mcqEnabled is omitted', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: MCQ_RESPONSE }],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      const result = await useCase.execute({ ...BASE_INPUT, isPaying: true });
      expect(result.mcqCount).toBe(0);
    });

    it('does not emit MCQ for free users even when mcqEnabled is true (server-side gate)', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: MCQ_RESPONSE }],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      const result = await useCase.execute({
        ...BASE_INPUT,
        isPaying: false,
        mcqEnabled: true,
      });
      const payload = readDeckPayload();
      expect(payload[0].cards[0].mcq).toBeFalsy();
      expect(result.mcqCount).toBe(0);
    });

    it('adds MCQ instructions to the generative prompt when the gate is open', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        mcqEnabled: true,
      });
      const [callArgs] = mockMessageCreate.mock.calls[0];
      const text = (
        callArgs.messages[0].content as Array<{ type: string; text?: string }>
      ).find((b) => b.type === 'text')?.text;
      expect(text).toMatch(/options/i);
      expect(text).toMatch(/correct_index/);
    });

    it('omits MCQ instructions when mcqEnabled is false', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        mcqEnabled: false,
      });
      const [callArgs] = mockMessageCreate.mock.calls[0];
      const text = (
        callArgs.messages[0].content as Array<{ type: string; text?: string }>
      ).find((b) => b.type === 'text')?.text;
      expect(text).not.toMatch(/correct_index/);
    });
  });

  describe('verbatim template auto-detect', () => {
    const VERBATIM_MIX_RESPONSE = JSON.stringify([
      {
        deck: 'Study sheet',
        cards: [
          {
            q: 'Which enzyme breaks down starch?',
            options: ['Lipase', 'Amylase', 'Protease', 'Lactase'],
            correct_index: 1,
          },
          { q: 'The capital of France is {{c1::Paris}}', a: '' },
          { q: 'What is ATP?', a: 'Energy currency' },
        ],
      },
    ]);

    function readDeckPayload(): Array<{
      cards: Array<{
        mcq?: boolean;
        cloze?: boolean;
        back?: string;
        options?: string[];
        correctIndices?: number[];
      }>;
    }> {
      const writeCall = (
        mockFs.writeFileSync as Mock<(p: string, data: string) => void>
      ).mock.calls.find(
        ([p]) =>
          typeof p === 'string' && (p as string).endsWith('deck_info.json')
      );
      return JSON.parse(writeCall![1] as string);
    }

    it('routes MCQ, cloze, and Q&A verbatim cards into their matching templates', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: VERBATIM_MIX_RESPONSE }],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      const result = await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        mode: 'verbatim',
        includeSourceImage: false,
      });

      const cards = readDeckPayload()[0].cards;
      expect(cards[0].mcq).toBe(true);
      expect(cards[0].options).toEqual([
        'Lipase',
        'Amylase',
        'Protease',
        'Lactase',
      ]);
      expect(cards[0].correctIndices).toEqual([1]);
      expect(cards[0].back).toBe('');
      expect(cards[1].mcq).toBeFalsy();
      expect(cards[1].cloze).toBe(true);
      expect(cards[2].mcq).toBeFalsy();
      expect(cards[2].cloze).toBe(false);
      expect(result.mcqCount).toBe(1);
      expect(result.mcqSkippedCount).toBe(0);
    });

    it('emits a verbatim MCQ card without the generative mcqEnabled toggle', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: VERBATIM_MIX_RESPONSE }],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        mode: 'verbatim',
        mcqEnabled: false,
      });
      expect(readDeckPayload()[0].cards[0].mcq).toBe(true);
    });

    it('falls back to a basic card when a verbatim MCQ fails strict validation', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [
          {
            type: 'text',
            text: JSON.stringify([
              {
                deck: 'Study sheet',
                cards: [
                  {
                    q: 'Pick one',
                    a: 'B',
                    options: ['A', 'B', 'C'],
                    correct_index: 1,
                  },
                ],
              },
            ]),
          },
        ],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      const result = await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        mode: 'verbatim',
      });
      const card = readDeckPayload()[0].cards[0];
      expect(card.mcq).toBeFalsy();
      expect(card.cloze).toBe(false);
      expect(result.mcqCount).toBe(0);
      expect(result.mcqSkippedCount).toBe(1);
    });

    it('leaves the back empty when a rejected MCQ carries no answer text', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [
          {
            type: 'text',
            text: JSON.stringify([
              {
                deck: 'Study sheet',
                cards: [
                  {
                    q: 'Pick one',
                    options: ['A', 'B', 'C'],
                    correct_index: 1,
                  },
                ],
              },
            ]),
          },
        ],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        mode: 'verbatim',
        includeSourceImage: false,
      });
      expect(readDeckPayload()[0].cards[0].back).toBe('');
    });

    it('keeps the rationale on the back of a generative MCQ card', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [
          {
            type: 'text',
            text: JSON.stringify([
              {
                deck: 'Study sheet',
                cards: [
                  {
                    q: 'Which enzyme breaks down starch?',
                    options: ['Lipase', 'Amylase', 'Protease', 'Lactase'],
                    correct_index: 1,
                    rationale: 'Amylase hydrolyses starch into maltose.',
                  },
                ],
              },
            ]),
          },
        ],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        mcqEnabled: true,
        includeSourceImage: false,
      });
      expect(readDeckPayload()[0].cards[0].back).toBe(
        'Amylase hydrolyses starch into maltose.'
      );
    });

    it('leaves the generative path on plain basic cards (no verbatim routing)', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [
          {
            type: 'text',
            text: JSON.stringify([
              {
                deck: 'Study sheet',
                cards: [{ q: 'Cloze {{c1::leak}}?', a: 'no' }],
              },
            ]),
          },
        ],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        mode: 'generative',
      });
      const card = readDeckPayload()[0].cards[0];
      expect(card.cloze).toBe(false);
      expect(card.mcq).toBeFalsy();
    });
  });

  describe('malformed Claude Vision response', () => {
    it('throws a 422 conversion-failure error when the JSON is truncated', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: '[{"deck":"X","cards":[{"q":' }],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await expect(
        useCase.execute({ ...BASE_INPUT, isPaying: true })
      ).rejects.toMatchObject({ status: 422 });
    });

    it('throws a 422 conversion-failure error when the response is not an array', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: '{"deck":"X","cards":[]}' }],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await expect(
        useCase.execute({ ...BASE_INPUT, isPaying: true })
      ).rejects.toMatchObject({ status: 422 });
    });

    it('converts a response that opens with a sentence of prose', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [
          {
            type: 'text',
            text:
              'Here are the flashcards from your photo:\n\n' +
              JSON.stringify([
                { deck: 'Study', cards: [{ q: 'Q1', a: 'A1' }] },
              ]),
          },
        ],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      const result = await useCase.execute({ ...BASE_INPUT, isPaying: true });
      expect(result.cardCount).toBe(1);
    });

    it('fails as a 422, not a TypeError, when the array holds bare cards', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [
          { type: 'text', text: JSON.stringify([{ q: 'Q1', a: 'A1' }]) },
        ],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await expect(
        useCase.execute({ ...BASE_INPUT, isPaying: true })
      ).rejects.toMatchObject({ status: 422 });
    });

    it('keeps the MCQ fields through parsing', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [
          {
            type: 'text',
            text: JSON.stringify([
              {
                deck: 'Study',
                cards: [
                  {
                    q: 'Which enzyme breaks down starch?',
                    options: ['Lipase', 'Amylase', 'Protease', 'Lactase'],
                    correct_index: 1,
                    rationale: 'Amylase hydrolyses starch.',
                  },
                ],
              },
            ]),
          },
        ],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      const result = await useCase.execute({
        ...BASE_INPUT,
        isPaying: true,
        mode: 'verbatim',
      });
      expect(result.mcqCount).toBe(1);
    });

    it('does not leak the raw model text in the thrown error message', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [
          { type: 'text', text: '[{"deck":"Secret Deck Name","cards":[{"q":' },
        ],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await expect(
        useCase.execute({ ...BASE_INPUT, isPaying: true })
      ).rejects.toMatchObject({
        message: expect.not.stringContaining('Secret Deck Name'),
      });
    });
  });

  describe('verbatim no-ready-made-questions vs unreadable', () => {
    it('throws a distinct no-ready-made-questions 422 when verbatim returns an empty array', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: '[]' }],
        usage: { input_tokens: 100, output_tokens: 10 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await expect(
        useCase.execute({ ...BASE_INPUT, isPaying: true, mode: 'verbatim' })
      ).rejects.toMatchObject({
        status: 422,
        code: 'no_ready_made_questions',
        message: expect.stringContaining('No ready-made questions'),
      });
    });

    it('throws no-ready-made-questions when verbatim returns a deck with no cards', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [
          {
            type: 'text',
            text: JSON.stringify([{ deck: 'Empty', cards: [] }]),
          },
        ],
        usage: { input_tokens: 100, output_tokens: 10 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await expect(
        useCase.execute({ ...BASE_INPUT, isPaying: true, mode: 'verbatim' })
      ).rejects.toMatchObject({
        status: 422,
        code: 'no_ready_made_questions',
      });
    });

    it.each([
      ['an empty array', '[]', 'generative'],
      ['a deck with no cards', '[{"deck":"Empty","cards":[]}]', 'generative'],
      ['an empty array with the default mode', '[]', undefined],
    ] as const)(
      'throws a distinct no-cards-generated 422 when generative mode returns %s',
      async (_label, text, mode) => {
        mockMessageCreate.mockResolvedValueOnce({
          content: [{ type: 'text', text }],
          usage: { input_tokens: 100, output_tokens: 10 },
        });
        const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
        await expect(
          useCase.execute({ ...BASE_INPUT, isPaying: true, mode })
        ).rejects.toMatchObject({
          status: 422,
          code: 'no_cards_generated',
          message:
            'Read the photo, but found nothing in it to turn into cards. Try a photo with more to study.',
        });
      }
    );

    it('throws no-cards-generated for an empty heading-driven reply', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: '[]' }],
        usage: { input_tokens: 100, output_tokens: 10 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await expect(
        useCase.execute({
          ...BASE_INPUT,
          isPaying: false,
          mode: 'generative',
          cardStyle: 'heading-driven',
        })
      ).rejects.toMatchObject({ status: 422, code: 'no_cards_generated' });
    });

    it.each([
      ['unparseable JSON', '[{"deck":"X","cards":[{"q":'],
      ['prose instead of JSON', 'I cannot see any study material here.'],
      ['an object instead of an array', '{"deck":"X"}'],
      ['an array with no usable deck in it', '[1,2]'],
      ['an array of decks with no cards list', '[{"deck":"X"}]'],
    ])(
      'keeps the unreadable 422 for %s in generative mode',
      async (_label, text) => {
        mockMessageCreate.mockResolvedValueOnce({
          content: [{ type: 'text', text }],
          usage: { input_tokens: 100, output_tokens: 10 },
        });
        const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
        await expect(
          useCase.execute({ ...BASE_INPUT, isPaying: true, mode: 'generative' })
        ).rejects.toMatchObject({
          status: 422,
          code: 'unreadable',
          message:
            "Couldn't read the cards from this photo. Try a clearer or less dense image.",
        });
      }
    );

    it('keeps the no-cards 422 and makes no read on the MCP path (generateCards) when generative mode returns an empty array', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: '[]' }],
        usage: { input_tokens: 100, output_tokens: 10 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await expect(
        useCase.generateCards({
          ...BASE_INPUT,
          isPaying: true,
          usageSurface: 'photo_to_deck_mcp',
        })
      ).rejects.toMatchObject({
        status: 422,
        code: 'no_cards_generated',
        message:
          'Read the photo, but found nothing in it to turn into cards. Try a photo with more to study.',
      });
      expect(mockMessageCreate).toHaveBeenCalledTimes(1);
      expect(
        (track as Mock).mock.calls.map(([name]) => name as string)
      ).not.toContain('photo_options_offered');
    });

    it('sends the prompt unchanged when no choice or note is given', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.generateCards({
        ...BASE_INPUT,
        isPaying: true,
        cardStyle: 'heading-driven',
      });
      const content = mockMessageCreate.mock.calls[0][0].messages[0]
        .content as { type: string; text?: string }[];
      expect(content.find((block) => block.type === 'text')?.text).toBe(
        buildHeadingDrivenVisionPrompt()
      );
    });

    it('keeps the unreadable 422 for unparseable JSON even in verbatim mode', async () => {
      mockMessageCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: '[{"deck":"X","cards":[{"q":' }],
        usage: { input_tokens: 100, output_tokens: 10 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await expect(
        useCase.execute({ ...BASE_INPUT, isPaying: true, mode: 'verbatim' })
      ).rejects.toMatchObject({
        status: 422,
        code: 'unreadable',
      });
    });

    it.each([
      [
        'unparseable',
        '[{"deck":"PRIVATE-DECK","cards":[{"q":"PRIVATE-Q',
        'generative',
        true,
      ],
      ['not_array', '{"deck":"PRIVATE-DECK"}', 'generative', true],
      ['empty', '[{"deck":"PRIVATE-DECK","cards":[]}]', 'generative', true],
      ['no_usable_decks', '[{"deck":"PRIVATE-DECK"}]', 'generative', true],
      [
        'no_questions',
        '[{"deck":"PRIVATE-DECK","cards":[]}]',
        'verbatim',
        true,
      ],
      [
        'unparseable',
        '[{"deck":"PRIVATE-DECK","cards":[{"q":"PRIVATE-Q',
        'generative',
        false,
      ],
    ] as const)(
      'logs a %s reply in %s mode (paying: %s) by length and hash, never its text',
      async (reason, text, mode, isPaying) => {
        const logSpy = vi
          .spyOn(console, 'log')
          .mockImplementation(() => undefined);
        try {
          mockMessageCreate.mockResolvedValueOnce({
            content: [{ type: 'text', text }],
            usage: { input_tokens: 100, output_tokens: 10 },
          });
          const useCase = new PhotoToFlashcardsUseCase(
            makeEventsStub(FREE_PHOTO_QUOTA_PER_MONTH - 1)
          );
          await expect(
            useCase.execute({ ...BASE_INPUT, isPaying, mode })
          ).rejects.toMatchObject({ status: 422 });

          const lines = logSpy.mock.calls.map(([line]) => String(line));
          const logged = lines.find((line) =>
            line.includes('vision_parse_failed')
          );
          expect(JSON.parse(logged!)).toMatchObject({
            reason,
            response_length: text.length,
            response_sha256_prefix: expect.any(String),
          });
          expect(lines.join('\n')).not.toContain('PRIVATE');
        } finally {
          logSpy.mockRestore();
        }
      }
    );

    it('logs reason no_questions for a verbatim empty parse so prod can tell it from a misread', async () => {
      const logSpy = vi
        .spyOn(console, 'log')
        .mockImplementation(() => undefined);
      mockMessageCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: '[]' }],
        usage: { input_tokens: 100, output_tokens: 10 },
      });
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await expect(
        useCase.execute({ ...BASE_INPUT, isPaying: true, mode: 'verbatim' })
      ).rejects.toMatchObject({ status: 422 });

      const logged = logSpy.mock.calls
        .map(([line]) => String(line))
        .find((line) => line.includes('vision_parse_failed'));
      expect(logged).toBeDefined();
      expect(JSON.parse(logged!) as { reason: string }).toMatchObject({
        event: 'vision_parse_failed',
        reason: 'no_questions',
      });
      logSpy.mockRestore();
    });
  });

  describe('deck builder failures', () => {
    function mockBuilder(stdout: string, stderr: string, exitCode: number) {
      (mockChild.spawn as Mock).mockReturnValue({
        stdout: { on: (_e: string, cb: (d: string) => void) => cb(stdout) },
        stderr: { on: (_e: string, cb: (d: string) => void) => cb(stderr) },
        on: (event: string, cb: (code: number) => void) => {
          if (event === 'close') setTimeout(() => cb(exitCode), 0);
        },
      });
    }

    it.each([
      [
        'a crash',
        '',
        "Traceback (most recent call last):\nFileNotFoundError: [Errno 2] No such file or directory: '/tmp/ws/What is photosynthesis.png'",
        1,
      ],
      [
        'a missing apkg path',
        'Wrote /tmp/ws/What is photosynthesis.txt',
        '',
        0,
      ],
    ])(
      'answers %s with a fixed message and keeps the card text out of logs',
      async (_case, stdout, stderr, exitCode) => {
        mockBuilder(stdout, stderr, exitCode);
        const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());

        const err = await useCase
          .execute({ ...BASE_INPUT, isPaying: true })
          .catch((e: unknown) => e);

        expect(err).toBeInstanceOf(PythonExitError);
        expect(err).toMatchObject({
          kind: 'unknown',
          message:
            'Something broke on our end building this deck. Try again. If it keeps failing, email support@2anki.net.',
        });
        expect(inspect(err)).not.toContain('photosynthesis');
      }
    );
  });

  describe('deck builder invocation', () => {
    it('spawns create_deck.py with deck_info.json and a trailing-slashed template dir', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({ ...BASE_INPUT, isPaying: true });
      expect(mockChild.spawn).toHaveBeenCalledTimes(1);
      const [, argv] = (mockChild.spawn as Mock).mock.calls[0];
      expect(argv).toHaveLength(3);
      expect(argv[0]).toMatch(/create_deck\.py$/);
      expect(argv[1]).toMatch(/deck_info\.json$/);
      expect(argv[2]).toMatch(/templates[\\/]$/);
    });

    it('writes a deck_info.json with deck.name (not deck.deck) so the Python script can read it', async () => {
      const useCase = new PhotoToFlashcardsUseCase(makeEventsStub());
      await useCase.execute({ ...BASE_INPUT, isPaying: true });
      const writeCall = (
        mockFs.writeFileSync as Mock<(p: string, data: string) => void>
      ).mock.calls.find(
        ([p]) => typeof p === 'string' && p.endsWith('deck_info.json')
      );
      expect(writeCall).toBeDefined();
      const payload = JSON.parse(writeCall![1] as string) as Array<{
        name?: string;
        deck?: string;
      }>;
      expect(payload[0]).toHaveProperty('name');
      expect(payload[0]).not.toHaveProperty('deck');
    });
  });
});
