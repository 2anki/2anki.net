import { vi, type Mock } from 'vitest';
import { SetChatConsentUseCase } from './SetChatConsentUseCase';

interface FakeUsersRepository {
  setChatConsent: Mock;
}

function buildFakeRepo(): FakeUsersRepository {
  return { setChatConsent: vi.fn().mockResolvedValue(undefined) };
}

describe('SetChatConsentUseCase', () => {
  it.each([['anthropic'], ['openai'], ['gemini'], ['mistral']] as const)(
    'records consent for the provider the user was shown: %s',
    async (provider) => {
      const repo = buildFakeRepo();
      const useCase = new SetChatConsentUseCase(repo);
      await useCase.execute(42, provider);
      expect(repo.setChatConsent).toHaveBeenCalledWith(42, provider);
    }
  );

  it('propagates repository errors', async () => {
    const repo = buildFakeRepo();
    repo.setChatConsent.mockRejectedValueOnce(new Error('DB error'));
    const useCase = new SetChatConsentUseCase(repo);
    await expect(useCase.execute(1, 'anthropic')).rejects.toThrow('DB error');
  });
});
