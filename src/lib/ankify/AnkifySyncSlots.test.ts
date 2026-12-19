import { describe, expect, it } from 'vitest';
import { AnkifySyncSlots } from './AnkifySyncSlots';

const manual = (owner: number) => ({ owner, background: false });
const background = (owner: number) => ({ owner, background: true });

describe('AnkifySyncSlots', () => {
  it('lets one owner hold one sync at a time, manual or background', () => {
    const slots = new AnkifySyncSlots(4, 1);

    const first = slots.tryTake(manual(1));

    expect(first.taken).toBe(true);
    expect(slots.tryTake(manual(1))).toEqual({
      taken: false,
      reason: 'owner_busy',
    });
    expect(slots.tryTake(background(1))).toEqual({
      taken: false,
      reason: 'owner_busy',
    });
    expect(slots.tryTake(manual(2)).taken).toBe(true);
  });

  it('frees the owner when the sync releases its slot', () => {
    const slots = new AnkifySyncSlots(4, 1);
    const first = slots.tryTake(manual(1));
    if (first.taken) {
      first.release();
    }

    expect(slots.tryTake(manual(1)).taken).toBe(true);
  });

  it('keeps the reserved slot for background syncs when manual syncs fill the rest', () => {
    const slots = new AnkifySyncSlots(4, 1);
    [1, 2, 3].forEach((owner) => slots.tryTake(manual(owner)));

    expect(slots.tryTake(manual(4))).toEqual({
      taken: false,
      reason: 'at_capacity',
    });
    expect(slots.tryTake(background(5)).taken).toBe(true);
    expect(slots.tryTake(background(6))).toEqual({
      taken: false,
      reason: 'at_capacity',
    });
  });

  it('counts a slot once when release is called twice', () => {
    const slots = new AnkifySyncSlots(2, 1);
    const first = slots.tryTake(manual(1));
    if (first.taken) {
      first.release();
      first.release();
    }
    slots.tryTake(manual(2));

    expect(slots.tryTake(manual(3))).toEqual({
      taken: false,
      reason: 'at_capacity',
    });
  });
});
