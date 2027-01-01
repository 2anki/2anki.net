import { createHash } from 'node:crypto';

import { getFeatureFlag } from '../featureFlags/getFeatureFlag';
import { SIGNED_IN_WALL_SPLIT_FLAG } from '../featureFlags/signedInWallSplit';
import { getDatabase } from '../../data_layer';
import { createAiCreditReaders } from '../../data_layer/createAiCreditReaders';
import { createAiGiftReaders } from '../../data_layer/createAiGiftReaders';
import type { AiGiftBalanceReaders } from '../claude/aiCredits/gift/giftBalance';
import { errorName } from '../log/errorName';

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

export type AiCreditHolderReaders = Pick<AiGiftBalanceReaders, 'findGrant'> & {
  sumActivePurchasedCredits(userId: number, now: Date): Promise<number>;
};

export function aiCreditHolderReaders(
  gifts: () => Pick<AiGiftBalanceReaders, 'findGrant'> = () =>
    createAiGiftReaders(getDatabase())
): AiCreditHolderReaders {
  return {
    findGrant: (userId) => gifts().findGrant(userId),
    sumActivePurchasedCredits: async (userId, now) =>
      (await createAiCreditReaders(getDatabase()).sumActivePurchasedCredits?.(
        userId,
        now
      )) ?? 0,
  };
}

function creditReadFailure(error: unknown): {
  name: string;
  code: string | null;
} {
  const code = (error as { code?: unknown })?.code;
  return {
    name: errorName(error),
    code: typeof code === 'string' ? code : null,
  };
}

async function holdsAiCredits(
  userId: number,
  readers: AiCreditHolderReaders
): Promise<boolean> {
  try {
    const [giftGrant, purchasedCredits] = await Promise.all([
      readers.findGrant(userId),
      readers.sumActivePurchasedCredits(userId, new Date()),
    ]);
    return giftGrant != null || purchasedCredits > 0;
  } catch (error) {
    console.error(
      '[signedInWallArm] credit read failed',
      creditReadFailure(error)
    );
    return true;
  }
}

export async function signedInWallArmFor(
  owner: string | number | null | undefined,
  readers: AiCreditHolderReaders = aiCreditHolderReaders()
): Promise<SignedInWallArm> {
  const userId = accountId(owner);
  if (userId == null || !(await isSignedInWallSplitLive())) {
    return 'off';
  }
  if (await holdsAiCredits(userId, readers)) {
    return 'off';
  }
  return resolveSignedInWallArm(userId, true);
}

export function signedInWallArmProps(arm: SignedInWallArm): {
  wall_split_arm?: SignedInWallTestArm;
} {
  return arm === 'off' ? {} : { wall_split_arm: arm };
}
