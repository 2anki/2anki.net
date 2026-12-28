import { describe, expect, it } from 'vitest';

import { pageTitleFromState, pageTitleState } from './pageTitleState';

describe('pageTitleState', () => {
  it('wraps a title so it travels in navigation state', () => {
    expect(pageTitleFromState(pageTitleState('Organic Chemistry'))).toBe(
      'Organic Chemistry'
    );
  });

  it.each([null, undefined, ''])('carries no state for %p', (title) => {
    expect(pageTitleState(title)).toBeUndefined();
  });
});

describe('pageTitleFromState', () => {
  it.each([
    ['no state', null],
    ['undefined state', undefined],
    ['a string', 'Organic Chemistry'],
    ['another shape', { returnTo: '/notion' }],
    ['a non-string title', { pageTitle: 42 }],
    ['an empty title', { pageTitle: '' }],
  ])('returns null for %s', (_label, state) => {
    expect(pageTitleFromState(state)).toBeNull();
  });
});
