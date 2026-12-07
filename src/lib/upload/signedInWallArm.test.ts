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

describe('signedInWallArmFor', () => {
  afterEach(() => __resetFeatureFlagModuleForTests());

  it('assigns no arm while the flag is off', async () => {
    flags({});
    await expect(signedInWallArmFor(idInArm('wall'))).resolves.toBe('off');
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
    await expect(signedInWallArmFor(null)).resolves.toBe('off');
    await expect(signedInWallArmFor('owner-1')).resolves.toBe('off');
    expect(get).not.toHaveBeenCalled();
  });

  it('assigns the hashed arm while the flag is on', async () => {
    flags({ [SIGNED_IN_WALL_SPLIT_FLAG]: true });
    await expect(signedInWallArmFor(idInArm('wall'))).resolves.toBe('wall');
    await expect(signedInWallArmFor(idInArm('control'))).resolves.toBe(
      'control'
    );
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
