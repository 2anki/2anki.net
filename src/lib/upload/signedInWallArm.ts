import { createHash } from 'node:crypto';

import { getFeatureFlag } from '../featureFlags/getFeatureFlag';
import { SIGNED_IN_WALL_SPLIT_FLAG } from '../featureFlags/signedInWallSplit';

export type SignedInWallTestArm = 'control' | 'wall';
export type SignedInWallArm = 'off' | SignedInWallTestArm;

export async function isSignedInWallSplitLive(): Promise<boolean> {
  try {
    return await getFeatureFlag(SIGNED_IN_WALL_SPLIT_FLAG, false);
  } catch (error) {
    console.error('[signedInWallArm] flag read failed', error);
    return false;
  }
}

function accountId(owner: string | number | null | undefined): number | null {
  if (owner == null || owner === '') {
    return null;
  }
  const userId = Number(owner);
  return Number.isInteger(userId) && userId > 0 ? userId : null;
}

// The arm comes from the account id, so it is the same on every device and
// needs no stored row. The salt keeps it independent of the pass-first split.
export function resolveSignedInWallArm(
  owner: string | number | null | undefined,
  testLive: boolean
): SignedInWallArm {
  const userId = accountId(owner);
  if (!testLive || userId == null) {
    return 'off';
  }
  const digest = createHash('sha256')
    .update(`signed-in-wall:${userId}`)
    .digest();
  return digest[0] % 2 === 0 ? 'wall' : 'control';
}

export async function signedInWallArmFor(
  owner: string | number | null | undefined
): Promise<SignedInWallArm> {
  if (accountId(owner) == null) {
    return 'off';
  }
  return resolveSignedInWallArm(owner, await isSignedInWallSplitLive());
}

export function signedInWallArmProps(arm: SignedInWallArm): {
  wall_split_arm?: SignedInWallTestArm;
} {
  return arm === 'off' ? {} : { wall_split_arm: arm };
}
