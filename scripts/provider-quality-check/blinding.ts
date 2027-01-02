import { randomInt } from 'node:crypto';

import type { CardModelProviderId } from '../../src/lib/claude/providers/CardModelProvider';

export const BLIND_LABELS = ['A', 'B', 'C', 'D'] as const;

export type BlindLabel = (typeof BLIND_LABELS)[number];

export type RandomInt = (maxExclusive: number) => number;

export const cryptoRandomInt: RandomInt = (maxExclusive) =>
  randomInt(maxExclusive);

export interface ProviderOutput<T> {
  provider: CardModelProviderId;
  output: T;
}

export interface BlindedOutput<T> {
  label: BlindLabel;
  output: T;
}

export interface BlindedFixture<T> {
  blinded: BlindedOutput<T>[];
  key: Partial<Record<BlindLabel, CardModelProviderId>>;
}

export function shuffled<T>(items: readonly T[], random: RandomInt): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index--) {
    const swapWith = random(index + 1);
    [copy[index], copy[swapWith]] = [copy[swapWith], copy[index]];
  }
  return copy;
}

export function blindFixture<T>(
  outputs: readonly ProviderOutput<T>[],
  random: RandomInt
): BlindedFixture<T> {
  if (outputs.length > BLIND_LABELS.length) {
    throw new Error(
      `At most ${BLIND_LABELS.length} outputs can be blinded per fixture`
    );
  }
  const order = shuffled(outputs, random);
  const key: Partial<Record<BlindLabel, CardModelProviderId>> = {};
  const blinded = order.map((entry, index) => {
    const label = BLIND_LABELS[index];
    key[label] = entry.provider;
    return { label, output: entry.output };
  });
  return { blinded, key };
}
