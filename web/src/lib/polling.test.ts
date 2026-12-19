// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepIfUnchanged, pollWhileVisible } from './polling';

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('pollWhileVisible', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('polls on every interval while the tab is visible', () => {
    const poll = vi.fn();
    const stop = pollWhileVisible(poll, 1000);

    vi.advanceTimersByTime(3000);

    expect(poll).toHaveBeenCalledTimes(3);
    stop();
  });

  it('skips ticks while the tab is hidden and polls at once when it returns', () => {
    const poll = vi.fn();
    const stop = pollWhileVisible(poll, 1000);

    setVisibility('hidden');
    vi.advanceTimersByTime(5000);
    expect(poll).not.toHaveBeenCalled();

    setVisibility('visible');
    expect(poll).toHaveBeenCalledTimes(1);
    stop();
  });

  it('stops polling and listening once stopped', () => {
    const poll = vi.fn();
    const stop = pollWhileVisible(poll, 1000);

    stop();
    vi.advanceTimersByTime(3000);
    setVisibility('visible');

    expect(poll).not.toHaveBeenCalled();
  });
});

describe('keepIfUnchanged', () => {
  it('keeps the previous value when the next one has the same content', () => {
    const previous = [{ id: 1, status: 'done' }];

    expect(keepIfUnchanged(previous, [{ id: 1, status: 'done' }])).toBe(
      previous
    );
  });

  it('takes the next value when the content differs', () => {
    const next = [{ id: 1, status: 'failed' }];

    expect(keepIfUnchanged([{ id: 1, status: 'done' }], next)).toBe(next);
  });

  it('takes the next value when there was none before', () => {
    const next = [{ id: 1 }];

    expect(keepIfUnchanged<{ id: number }[] | undefined>(undefined, next)).toBe(
      next
    );
  });
});
