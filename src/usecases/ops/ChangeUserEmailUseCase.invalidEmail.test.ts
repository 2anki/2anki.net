import { vi } from 'vitest';

vi.mock('../../lib/User/disposableEmail/lookupMailHosts', () => ({
  lookupMailHosts: vi.fn(async () => []),
}));

import {
  ChangeUserEmailRepository,
  ChangeUserEmailUseCase,
} from './ChangeUserEmailUseCase';

function buildRepository(storedEmail: string) {
  const users = [{ id: 7, email: storedEmail }];
  const repository: ChangeUserEmailRepository = {
    getByEmail: vi.fn(async (email: string) =>
      users.find((user) => user.email === email.trim().toLowerCase())
    ),
    changeEmailAndRelinkSubscriptions: vi.fn(
      async (currentEmail: string, newEmail: string) => {
        for (const user of users) {
          if (user.email === currentEmail) user.email = newEmail;
        }
      }
    ),
  };
  return { repository, users };
}

describe('ChangeUserEmailUseCase refuses a new address that is not an email', () => {
  it.each(['+1 555 0100', 'Jane Doe', 'jane@localhost', 'a <b@example.com>'])(
    'answers %j with invalid_email and changes nothing',
    async (newEmail) => {
      const { repository, users } = buildRepository('jane@example.com');

      const outcome = await new ChangeUserEmailUseCase(repository).execute({
        currentEmail: 'jane@example.com',
        newEmail,
      });

      expect(outcome).toEqual({ success: false, reason: 'invalid_email' });
      expect(users).toEqual([{ id: 7, email: 'jane@example.com' }]);
      expect(
        repository.changeEmailAndRelinkSubscriptions
      ).not.toHaveBeenCalled();
    }
  );

  it('still finds a legacy account whose stored address is not an email', async () => {
    const { repository, users } = buildRepository('janedoe');

    const outcome = await new ChangeUserEmailUseCase(repository).execute({
      currentEmail: ' JaneDoe ',
      newEmail: 'Jane@Example.com',
    });

    expect(outcome).toEqual({ success: true, userId: 7 });
    expect(users).toEqual([{ id: 7, email: 'jane@example.com' }]);
  });
});
