import { vi } from 'vitest';
import type { Knex } from 'knex';

const mockCountByNameForUser = vi.hoisted(() => vi.fn());
const mockGetCardUsage = vi.hoisted(() => vi.fn());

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

vi.mock('../../lib/claude/aiSpendGuard', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/claude/aiSpendGuard')>()),
  readAiBudgetStatus: async () =>
    Promise.resolve({ exhausted: true, balance: null }),
}));

import { buildPhotoToFlashcardsUseCase } from './buildPhotoToFlashcardsUseCase';

describe('buildPhotoToFlashcardsUseCase', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads the account terms, so a free throwaway-email account is refused', async () => {
    mockGetCardUsage.mockResolvedValue({
      cards_used: 0,
      month_started_at: null,
      disposable_email: true,
    });
    const useCase = buildPhotoToFlashcardsUseCase({} as Knex);

    await expect(
      useCase.generateCards({
        imageBase64: 'abc',
        mediaType: 'image/png',
        deckName: 'Notes',
        owner: '42',
        isPaying: false,
        imageDimensions: { width: 1, height: 1 },
      })
    ).rejects.toMatchObject({ status: 429, code: 'disposable_email' });
    expect(mockGetCardUsage).toHaveBeenCalledWith(42);
    expect(mockCountByNameForUser).not.toHaveBeenCalled();
  });
});
