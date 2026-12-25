import { vi } from 'vitest';

import { DeleteInactiveUsersUseCase } from './DeleteInactiveUsersUseCase';
import { InMemoryInactivityEmailRepository } from '../../data_layer/InactivityEmailRepository';
import { InMemorySuppressionEventsRepository } from '../../data_layer/SuppressionEventsRepository';
import { appleTokenRevocationOnDefaultDatabase } from '../../services/AppleTokenRevocationService';

const defaultRevocation = vi.hoisted(() => ({
  revokeForUser: vi.fn(async (_userId: number) => undefined),
}));

vi.mock(
  '../../services/AppleTokenRevocationService',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../services/AppleTokenRevocationService')
    >()),
    appleTokenRevocationOnDefaultDatabase: vi.fn(() => defaultRevocation),
  })
);

describe('DeleteInactiveUsersUseCase default Apple revocation', () => {
  it('revokes through the default-database revoker when the caller wires none, as server.ts and the ops command do', async () => {
    const inactivity = new InMemoryInactivityEmailRepository();
    inactivity.seedUsersToDelete([{ id: 11, email: 'idle@example.com' }]);
    const deleter = { deleteUser: vi.fn().mockResolvedValue(undefined) };

    const useCase = new DeleteInactiveUsersUseCase(
      inactivity,
      deleter,
      new InMemorySuppressionEventsRepository()
    );
    await useCase.execute(false);

    expect(appleTokenRevocationOnDefaultDatabase).toHaveBeenCalledWith(
      'inactive_deletion'
    );
    expect(defaultRevocation.revokeForUser).toHaveBeenCalledWith(11);
    expect(deleter.deleteUser).toHaveBeenCalledWith('11');
  });
});
