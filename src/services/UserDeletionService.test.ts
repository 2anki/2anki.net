import { vi } from 'vitest';
import { UserDeletionService } from './UserDeletionService';

const notConnectedToNotion = {
  getNotionData: async () => null,
  getNotionToken: async () => null,
  isBotHeldByAnotherOwner: async () => false,
};

describe('UserDeletionService', () => {
  it('sweeps the user attachment prefix before deleting the user', async () => {
    const calls: string[] = [];
    const service = new UserDeletionService(
      {
        deleteUser: async (owner) => {
          calls.push(`delete:${owner}`);
          return 1;
        },
      },
      {
        deleteByPrefix: async (prefix) => {
          calls.push(`sweep:${prefix}`);
          return 3;
        },
      },
      notConnectedToNotion
    );

    await service.deleteUser('42');

    expect(calls).toEqual(['sweep:chat-attachments/42/', 'delete:42']);
  });

  it('still deletes the user when the sweep fails', async () => {
    const deleteUser = vi.fn().mockResolvedValue(1);
    const service = new UserDeletionService(
      { deleteUser },
      {
        deleteByPrefix: vi.fn().mockRejectedValue(new Error('storage down')),
      },
      notConnectedToNotion
    );

    await service.deleteUser('42');

    expect(deleteUser).toHaveBeenCalledWith('42');
  });

  it('propagates a repository failure', async () => {
    const service = new UserDeletionService(
      { deleteUser: vi.fn().mockRejectedValue(new Error('db down')) },
      { deleteByPrefix: vi.fn().mockResolvedValue(0) },
      notConnectedToNotion
    );

    await expect(service.deleteUser('42')).rejects.toThrow('db down');
  });
});
