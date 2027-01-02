import { vi, type Mock } from 'vitest';
import { SetChatConsentUseCase } from './SetChatConsentUseCase';

interface FakeUsersRepository {
  setChatConsent: Mock;
}

function buildFakeRepo(): FakeUsersRepository {
  return { setChatConsent: vi.fn().mockResolvedValue(undefined) };
}

function choiceRepoStoring(stored: string | null) {
  return {
    get: vi.fn().mockResolvedValue(stored),
    set: vi.fn(),
  };
}

describe('SetChatConsentUseCase', () => {
  it.each([
    ['anthropic', null],
    ['anthropic', 'anthropic'],
    ['openai', 'openai'],
    ['anthropic', 'not-a-provider'],
  ])(
    'records consent for %s when the stored choice is %s',
    async (expected, stored) => {
      const repo = buildFakeRepo();
      const useCase = new SetChatConsentUseCase(
        repo,
        choiceRepoStoring(stored)
      );
      await useCase.execute(42);
      expect(repo.setChatConsent).toHaveBeenCalledWith(42, expected);
    }
  );

  it('propagates repository errors', async () => {
    const repo = buildFakeRepo();
    repo.setChatConsent.mockRejectedValueOnce(new Error('DB error'));
    const useCase = new SetChatConsentUseCase(repo, choiceRepoStoring(null));
    await expect(useCase.execute(1)).rejects.toThrow('DB error');
  });
});
