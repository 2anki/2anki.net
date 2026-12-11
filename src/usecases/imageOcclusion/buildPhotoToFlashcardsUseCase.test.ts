import { vi } from 'vitest';
import type { Knex } from 'knex';

const mockCountByNameForUser = vi.hoisted(() => vi.fn());
const mockGetCardUsage = vi.hoisted(() => vi.fn());
const purchased = vi.hoisted(() => ({ credits: 0 }));

vi.mock('../../data_layer/EventsRepository', () => ({
  EventsRepository: vi.fn().mockImplementation(function () {
    return { countByNameForUser: mockCountByNameForUser };
  }),
}));

vi.mock('../../data_layer/UsersRepository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return { getCardUsage: mockGetCardUsage };
  }),
}));

vi.mock('../../data_layer/createAiCreditReaders', () => ({
  createAiCreditReaders: () => ({
    getPlanInputs: async () => ({
      passes: [],
      subscriptions: [],
      patreon: false,
      ankifyAccess: false,
    }),
    sumActiveCredits: async () => 500,
    sumActivePurchasedCredits: async () => purchased.credits,
    activeGrantsLeft: async () => [],
    activePurchasedGrantsLeft: async () => [],
    activeGrantWindow: async () => ({
      windowStart: new Date('2026-12-01T00:00:00Z'),
      windowEnd: new Date('2027-12-01T00:00:00Z'),
    }),
    userCostSince: async () => 0,
    userCostSplitSince: async () => ({ costUsd: 0, boughtCredits: 0 }),
  }),
}));

import { buildPhotoToFlashcardsUseCase } from './buildPhotoToFlashcardsUseCase';

const PHOTO = {
  imageBase64: 'abc',
  mediaType: 'image/png' as const,
  deckName: 'Notes',
  owner: '42',
  isPaying: false,
  imageDimensions: { width: 1, height: 1 },
};

describe('buildPhotoToFlashcardsUseCase', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    purchased.credits = 0;
    mockCountByNameForUser.mockResolvedValue(5);
    mockGetCardUsage.mockResolvedValue({
      cards_used: 0,
      month_started_at: null,
      disposable_email: true,
    });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('refuses a free throwaway-email account whose credits are not bought', async () => {
    const useCase = buildPhotoToFlashcardsUseCase({} as Knex);

    await expect(useCase.generateCards(PHOTO)).rejects.toMatchObject({
      status: 429,
      code: 'disposable_email',
    });
    expect(mockGetCardUsage).toHaveBeenCalledWith(42);
    expect(mockCountByNameForUser).not.toHaveBeenCalled();
  });

  it('counts only bought credits, so a covering pack leaves the monthly quota in charge', async () => {
    purchased.credits = 250;
    const useCase = buildPhotoToFlashcardsUseCase({} as Knex);

    await expect(useCase.generateCards(PHOTO)).rejects.toMatchObject({
      status: 429,
      used: 5,
      limit: 5,
    });
    expect(mockCountByNameForUser).toHaveBeenCalledTimes(1);
  });
});
