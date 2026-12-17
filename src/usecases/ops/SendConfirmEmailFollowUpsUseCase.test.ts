import { vi, type Mock } from 'vitest';

import {
  FOLLOW_UP_LINK_VALID_FOR_MS,
  SendConfirmEmailFollowUpsUseCase,
} from './SendConfirmEmailFollowUpsUseCase';
import { confirmEmailNoticeKey } from './SendConfirmEmailNoticesUseCase';
import { InMemorySubscriptionRecoveryNotificationsRepository } from '../../data_layer/SubscriptionRecoveryNotificationsRepository';
import type { MagicTokenPurpose } from '../../data_layer/MagicTokenRepository';

const NOW = new Date('2026-12-18T09:00:00.000Z');

interface MintedLink {
  owner: number;
  purpose: MagicTokenPurpose;
  expiresAt: Date;
  used: boolean;
}

const fakeLinks = () => {
  const minted = new Map<string, MintedLink>();
  return {
    minted,
    create: vi.fn(
      async (
        token: string,
        owner: number,
        purpose: MagicTokenPurpose,
        expiresAt: Date
      ) => {
        minted.set(token, { owner, purpose, expiresAt, used: false });
      }
    ),
    markUsed: vi.fn(async (token: string) => {
      const link = minted.get(token);
      if (link != null) {
        link.used = true;
      }
    }),
  };
};

interface Setup {
  candidates: string[];
  lockedOut: Record<string, number>;
  firstNoticeSentTo?: string[];
  send?: Mock<(to: string, signInToken: string) => Promise<boolean>>;
  runExclusively?: (key: number, fn: () => Promise<void>) => Promise<boolean>;
}

const build = async ({
  candidates,
  lockedOut,
  firstNoticeSentTo = candidates,
  send = vi
    .fn<(to: string, signInToken: string) => Promise<boolean>>()
    .mockResolvedValue(true),
  runExclusively = async (_key, fn) => {
    await fn();
    return true;
  },
}: Setup) => {
  const sent = new InMemorySubscriptionRecoveryNotificationsRepository();
  for (const email of firstNoticeSentTo) {
    await sent.recordNotified(confirmEmailNoticeKey(email));
  }
  const links = fakeLinks();
  let tokenNumber = 0;
  const useCase = new SendConfirmEmailFollowUpsUseCase({
    accounts: { findCandidateEmails: async () => candidates },
    sent,
    emailService: { sendConfirmEmailFollowUp: send },
    lockedOutAccountId: async (email) => lockedOut[email] ?? null,
    signInLinks: links,
    lock: { runExclusively },
    newToken: () => `token-${++tokenNumber}`,
    now: () => NOW,
  });
  return { useCase, send, sent, links };
};

describe('SendConfirmEmailFollowUpsUseCase', () => {
  it('counts only first notice recipients still locked out, and sends nothing on a dry run', async () => {
    const { useCase, send, links } = await build({
      candidates: ['a@x.test', 'b@x.test', 'c@x.test'],
      lockedOut: { 'a@x.test': 1, 'c@x.test': 3 },
      firstNoticeSentTo: ['a@x.test', 'b@x.test'],
    });

    await expect(useCase.execute(true)).resolves.toEqual({
      count: 1,
      failed: 0,
      suppressed: 0,
      alreadyRunning: false,
      dryRun: true,
    });
    expect(send).not.toHaveBeenCalled();
    expect(links.create).not.toHaveBeenCalled();
  });

  it('sends each recipient a sign-in link for the locked account itself', async () => {
    const { useCase, send, links } = await build({
      candidates: ['a@x.test', 'b@x.test'],
      lockedOut: { 'a@x.test': 41, 'b@x.test': 42 },
    });

    await expect(useCase.execute(false)).resolves.toMatchObject({
      count: 2,
      dryRun: false,
    });
    expect(send.mock.calls).toEqual([
      ['a@x.test', 'token-1'],
      ['b@x.test', 'token-2'],
    ]);
    expect(links.minted.get('token-1')).toEqual({
      owner: 41,
      purpose: 'login',
      expiresAt: new Date(NOW.getTime() + FOLLOW_UP_LINK_VALID_FOR_MS),
      used: false,
    });
    expect(links.minted.get('token-2')).toMatchObject({ owner: 42 });
  });

  it('keeps the sign-in link working for seven days', () => {
    expect(FOLLOW_UP_LINK_VALID_FOR_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it('skips an address that is no longer locked out when the send runs', async () => {
    const { useCase, send, links } = await build({
      candidates: ['a@x.test'],
      lockedOut: {},
    });

    await expect(useCase.execute(false)).resolves.toMatchObject({ count: 0 });
    expect(send).not.toHaveBeenCalled();
    expect(links.create).not.toHaveBeenCalled();
  });

  it('never sends the follow-up to an address twice', async () => {
    const { useCase, send } = await build({
      candidates: ['a@x.test'],
      lockedOut: { 'a@x.test': 1 },
    });

    await useCase.execute(false);
    const second = await useCase.execute(false);

    expect(second.count).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
    await expect(useCase.execute(true)).resolves.toMatchObject({ count: 0 });
  });

  it('spends the link and frees the address when the provider suppresses the send', async () => {
    const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const { useCase, links } = await build({
      candidates: ['a@x.test'],
      lockedOut: { 'a@x.test': 1 },
      send,
    });

    const first = await useCase.execute(false);
    const second = await useCase.execute(false);

    expect(first).toMatchObject({ count: 0, suppressed: 1 });
    expect(links.minted.get('token-1')?.used).toBe(true);
    expect(second).toMatchObject({ count: 1 });
    expect(links.minted.get('token-2')?.used).toBe(false);
  });

  it('spends the link and retries the address after a failed send', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(true);
    const { useCase, links } = await build({
      candidates: ['a@x.test'],
      lockedOut: { 'a@x.test': 1 },
      send,
    });

    const first = await useCase.execute(false);
    const second = await useCase.execute(false);

    expect(first).toMatchObject({ count: 0, failed: 1 });
    expect(links.minted.get('token-1')?.used).toBe(true);
    expect(second).toMatchObject({ count: 1, failed: 0 });
  });

  it('spends the link and sends nothing when the account leaves the address while the link is made', async () => {
    const lockedOut: Record<string, number> = { 'a@x.test': 1 };
    const { useCase, send, links } = await build({
      candidates: ['a@x.test'],
      lockedOut,
    });
    const mint = links.create.getMockImplementation()!;
    links.create.mockImplementation(async (...args) => {
      await mint(...args);
      lockedOut['a@x.test'] = 2;
    });

    await expect(useCase.execute(false)).resolves.toMatchObject({ count: 0 });
    expect(send).not.toHaveBeenCalled();
    expect(links.minted.get('token-1')).toMatchObject({
      owner: 1,
      used: true,
    });
  });

  it('frees the address for a retry even when spending the link fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(true);
    const { useCase, links } = await build({
      candidates: ['a@x.test'],
      lockedOut: { 'a@x.test': 1 },
      send,
    });
    links.markUsed.mockRejectedValueOnce(new Error('db down'));

    const first = await useCase.execute(false);
    const second = await useCase.execute(false);

    expect(first).toMatchObject({ count: 0, failed: 1 });
    expect(second).toMatchObject({ count: 1 });
    expect(send).toHaveBeenLastCalledWith('a@x.test', 'token-2');
  });

  it('stops after three failures in a row', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const send = vi.fn().mockRejectedValue(new Error('down'));
    const { useCase } = await build({
      candidates: ['a@x.test', 'b@x.test', 'c@x.test', 'd@x.test'],
      lockedOut: {
        'a@x.test': 1,
        'b@x.test': 2,
        'c@x.test': 3,
        'd@x.test': 4,
      },
      send,
    });

    await expect(useCase.execute(false)).resolves.toMatchObject({ failed: 3 });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('claims the address before the email goes out', async () => {
    const { useCase, sent, send } = await build({
      candidates: ['a@x.test'],
      lockedOut: { 'a@x.test': 1 },
    });
    const recordNotified = vi.spyOn(sent, 'recordNotified');

    await useCase.execute(false);

    expect(recordNotified).toHaveBeenCalledTimes(1);
    expect(recordNotified.mock.invocationCallOrder[0]).toBeLessThan(
      send.mock.invocationCallOrder[0]
    );
  });

  it('sends nothing when the claim cannot be recorded', async () => {
    const { useCase, sent, send, links } = await build({
      candidates: ['a@x.test'],
      lockedOut: { 'a@x.test': 1 },
    });
    vi.spyOn(sent, 'recordNotified').mockRejectedValue(new Error('db down'));

    await expect(useCase.execute(false)).rejects.toThrow(Error);
    expect(send).not.toHaveBeenCalled();
    expect(links.create).not.toHaveBeenCalled();
  });

  it('sends nothing while another run holds the lock', async () => {
    const { useCase, send } = await build({
      candidates: ['a@x.test'],
      lockedOut: { 'a@x.test': 1 },
      runExclusively: async () => false,
    });

    await expect(useCase.execute(false)).resolves.toMatchObject({
      count: 0,
      alreadyRunning: true,
    });
    expect(send).not.toHaveBeenCalled();
  });
});
