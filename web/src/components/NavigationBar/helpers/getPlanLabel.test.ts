import { describe, expect, it } from 'vitest';
import { getDatedPassName, getPlanLabel, isPayingUser } from './getPlanLabel';

describe('getPlanLabel', () => {
  it('returns Lifetime when locals.patreon is true', () => {
    expect(getPlanLabel({ patreon: true })).toBe('Lifetime');
  });

  it('returns Pro when only subscriber is true', () => {
    expect(getPlanLabel({ subscriber: true })).toBe('Pro');
  });

  it('prefers Lifetime when both flags are true', () => {
    expect(getPlanLabel({ patreon: true, subscriber: true })).toBe('Lifetime');
  });

  it('returns Free when neither flag is set', () => {
    expect(getPlanLabel({})).toBe('Free');
  });

  it('returns Free for null locals', () => {
    expect(getPlanLabel(null)).toBe('Free');
  });

  it('returns Free for undefined locals', () => {
    expect(getPlanLabel(undefined)).toBe('Free');
  });

  it.each([
    ['24h', 'Day Pass'],
    ['7d', 'Week Pass'],
    ['120d', 'Semester Pass'],
  ] as const)('names the %s pass a pass holder bought', (passKind, name) => {
    expect(getPlanLabel({ subscriber: true, passKind })).toBe(name);
  });

  it('keeps Pro for an Apple-billed subscription', () => {
    expect(getPlanLabel({ subscriber: true, passKind: 'unlimited' })).toBe(
      'Pro'
    );
  });

  it('keeps Pro for an Auto Sync subscriber', () => {
    expect(getPlanLabel({ subscriber: true, autoSyncActive: true })).toBe(
      'Pro'
    );
  });

  it('keeps Lifetime for a lifetime member who also holds a pass', () => {
    expect(
      getPlanLabel({ patreon: true, subscriber: true, passKind: '7d' })
    ).toBe('Lifetime');
  });
});

describe('getDatedPassName', () => {
  it('names the pass a pass holder bought', () => {
    expect(getDatedPassName({ subscriber: true, passKind: '120d' })).toBe(
      'Semester Pass'
    );
  });

  it.each([
    ['a monthly subscriber', { subscriber: true }],
    ['an Apple-billed subscriber', { subscriber: true, passKind: 'unlimited' }],
    ['a free user', {}],
    ['a lifetime member with a pass', { patreon: true, passKind: '24h' }],
  ] as const)('is null for %s', (_label, locals) => {
    expect(getDatedPassName(locals)).toBeNull();
  });
});

describe('isPayingUser', () => {
  it('is true for patreon', () => {
    expect(isPayingUser({ patreon: true })).toBe(true);
  });

  it('is true for subscriber', () => {
    expect(isPayingUser({ subscriber: true })).toBe(true);
  });

  it('is false for neither', () => {
    expect(isPayingUser({})).toBe(false);
  });

  it('is false for null', () => {
    expect(isPayingUser(null)).toBe(false);
  });
});
