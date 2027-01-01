import { vi } from 'vitest';
import { createHash } from 'node:crypto';

import {
  isSignedInWallSplitLive,
  resolveSignedInWallArm,
  signedInWallArmFor,
  signedInWallArmProps,
} from './signedInWallArm';
import { resolvePassFirstArm } from './passFirstArm';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../featureFlags/getFeatureFlag';
import { SIGNED_IN_WALL_SPLIT_FLAG } from '../featureFlags/signedInWallSplit';
import type { AiGiftGrant } from '../claude/aiCredits/gift/giftBalance';

function flags(values: Record<string, boolean>, fails = false) {
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) =>
        fails
          ? Promise.reject(new Error('db down'))
          : Promise.resolve(values[key] ?? null),
      set: () => Promise.resolve(null),
    },
  });
}

function idInArm(arm: 'control' | 'wall'): number {
  for (let id = 1; id < 100; id++) {
    if (resolveSignedInWallArm(id, true) === arm) return id;
  }
  throw new Error(`no id in ${arm}`);
}

describe('resolveSignedInWallArm', () => {
  it('puts every account outside the test while the flag is off', () => {
    for (let id = 1; id <= 200; id++) {
      expect(resolveSignedInWallArm(id, false)).toBe('off');
    }
  });

  it.each([null, undefined, '', 'abc', 0, -4, Number.NaN])(
    'puts an owner that is not an account id (%s) outside the test',
    (owner) => {
      expect(resolveSignedInWallArm(owner, true)).toBe('off');
    }
  );

  it('keeps an account in the same arm on every request', () => {
    const first = resolveSignedInWallArm(4711, true);
    for (let i = 0; i < 5; i++) {
      expect(resolveSignedInWallArm(4711, true)).toBe(first);
    }
  });

  it('gives the same arm to a numeric and a string owner', () => {
    for (let id = 1; id <= 50; id++) {
      expect(resolveSignedInWallArm(String(id), true)).toBe(
        resolveSignedInWallArm(id, true)
      );
    }
  });

  it('picks the arm from the salted sha256 of the account id', () => {
    for (let id = 1; id <= 50; id++) {
      const digest = createHash('sha256')
        .update(`signed-in-wall:${id}`)
        .digest();
      expect(resolveSignedInWallArm(id, true)).toBe(
        digest[0] % 2 === 0 ? 'wall' : 'control'
      );
    }
  });

  it('splits accounts close to half and half', () => {
    const ids = Array.from({ length: 2000 }, (_, i) => i + 1);
    const wall = ids.filter(
      (id) => resolveSignedInWallArm(id, true) === 'wall'
    ).length;
    expect(wall).toBeGreaterThan(900);
    expect(wall).toBeLessThan(1100);
  });

  it('does not line up with the pass-first split', () => {
    const ids = Array.from({ length: 2000 }, (_, i) => i + 1);
    const agree = ids.filter(
      (id) =>
        (resolveSignedInWallArm(id, true) === 'wall') ===
        (resolvePassFirstArm(String(id), true) === 'pass_first')
    ).length;
    expect(agree).toBeGreaterThan(900);
    expect(agree).toBeLessThan(1100);
  });
});

describe('isSignedInWallSplitLive', () => {
  afterEach(() => __resetFeatureFlagModuleForTests());

  it('reads the signed_in_wall_split flag', async () => {
    flags({ [SIGNED_IN_WALL_SPLIT_FLAG]: true });
    await expect(isSignedInWallSplitLive()).resolves.toBe(true);
  });

  it('is off while the flag is unset', async () => {
    flags({});
    await expect(isSignedInWallSplitLive()).resolves.toBe(false);
  });

  it('is off when the flag cannot be read', async () => {
    flags({}, true);
    await expect(isSignedInWallSplitLive()).resolves.toBe(false);
  });
});

function creditHolderReaders(
  held: { giftGrant?: AiGiftGrant | null; purchasedCredits?: number } = {}
) {
  return {
    findGrant: vi.fn(async () => held.giftGrant ?? null),
    sumActivePurchasedCredits: vi.fn(async () => held.purchasedCredits ?? 0),
  };
}

const usedUpGift: AiGiftGrant = {
  id: 9,
  userId: 1,
  credits: 100,
  claimedAt: new Date('2026-11-01T00:00:00.000Z'),
  expiresAt: new Date('2026-11-08T00:00:00.000Z'),
};

describe('signedInWallArmFor', () => {
  afterEach(() => __resetFeatureFlagModuleForTests());

  it('assigns no arm while the flag is off', async () => {
    flags({});
    await expect(
      signedInWallArmFor(idInArm('wall'), creditHolderReaders())
    ).resolves.toBe('off');
  });

  it('reads no credits while the flag is off', async () => {
    flags({});
    const readers = creditHolderReaders();

    await signedInWallArmFor(idInArm('wall'), readers);

    expect(readers.findGrant).not.toHaveBeenCalled();
    expect(readers.sumActivePurchasedCredits).not.toHaveBeenCalled();
  });

  it.each([
    ['an unexpired bought pack', { purchasedCredits: 250 }],
    ['a claimed gift, even one used up or expired', { giftGrant: usedUpGift }],
    ['both', { purchasedCredits: 1, giftGrant: usedUpGift }],
  ])(
    'keeps an account holding %s out of the test in either arm',
    async (_case, held) => {
      flags({ [SIGNED_IN_WALL_SPLIT_FLAG]: true });
      const wallId = idInArm('wall');
      const controlId = idInArm('control');

      await expect(
        signedInWallArmFor(wallId, creditHolderReaders(held))
      ).resolves.toBe('off');
      await expect(
        signedInWallArmFor(controlId, creditHolderReaders(held))
      ).resolves.toBe('off');
    }
  );

  it('reads the credits of the account it assigns', async () => {
    flags({ [SIGNED_IN_WALL_SPLIT_FLAG]: true });
    const readers = creditHolderReaders();
    const id = idInArm('wall');

    await signedInWallArmFor(String(id), readers);

    expect(readers.findGrant).toHaveBeenCalledWith(id);
    expect(readers.sumActivePurchasedCredits).toHaveBeenCalledWith(
      id,
      expect.any(Date)
    );
  });

  it('keeps the account out of the test when its credits cannot be read', async () => {
    flags({ [SIGNED_IN_WALL_SPLIT_FLAG]: true });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const readers = {
      findGrant: vi.fn(async () => null),
      sumActivePurchasedCredits: vi.fn(async () => {
        throw new Error('db down');
      }),
    };

    await expect(signedInWallArmFor(idInArm('wall'), readers)).resolves.toBe(
      'off'
    );
    expect(error).toHaveBeenCalledWith('[signedInWallArm] credit read failed', {
      name: 'Error',
      code: null,
    });
    error.mockRestore();
  });

  it('logs only the class and code of a failed credit read, never its message, SQL or bindings', async () => {
    flags({ [SIGNED_IN_WALL_SPLIT_FLAG]: true });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const knexError = Object.assign(
      new Error(
        'select sum("credits") from "ai_credit_grants" where "user_id" = $1 - relation does not exist'
      ),
      {
        name: 'DatabaseError',
        code: '42P01',
        sql: 'select sum("credits") from "ai_credit_grants" where "user_id" = ?',
        bindings: [4242],
      }
    );
    const readers = {
      findGrant: vi.fn(async () => {
        throw knexError;
      }),
      sumActivePurchasedCredits: vi.fn(async () => 0),
    };

    await signedInWallArmFor(idInArm('wall'), readers);

    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]).toEqual([
      '[signedInWallArm] credit read failed',
      { name: 'DatabaseError', code: '42P01' },
    ]);
    expect(JSON.stringify(error.mock.calls[0])).not.toMatch(
      /ai_credit_grants|4242/
    );
    error.mockRestore();
  });

  it('does not read the flag for an owner that is not an account id', async () => {
    const get = vi.fn().mockResolvedValue(true);
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get,
        set: () => Promise.resolve(null),
      },
    });
    await expect(signedInWallArmFor(null, creditHolderReaders())).resolves.toBe(
      'off'
    );
    await expect(
      signedInWallArmFor('owner-1', creditHolderReaders())
    ).resolves.toBe('off');
    expect(get).not.toHaveBeenCalled();
  });

  it('assigns the hashed arm to an account with no credits while the flag is on', async () => {
    flags({ [SIGNED_IN_WALL_SPLIT_FLAG]: true });
    await expect(
      signedInWallArmFor(idInArm('wall'), creditHolderReaders())
    ).resolves.toBe('wall');
    await expect(
      signedInWallArmFor(idInArm('control'), creditHolderReaders())
    ).resolves.toBe('control');
  });
});

describe('signedInWallArmProps', () => {
  it('adds nothing outside the test', () => {
    expect(signedInWallArmProps('off')).toEqual({});
  });

  it.each(['control', 'wall'] as const)('names the %s arm', (arm) => {
    expect(signedInWallArmProps(arm)).toEqual({ wall_split_arm: arm });
  });
});
