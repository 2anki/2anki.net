import { FailureCounter } from './FailureCounter';

const WINDOW_MS = 60_000;

function counterAt(clock: { now: number }) {
  return new FailureCounter({
    windowMs: WINDOW_MS,
    maxFailures: 3,
    now: () => clock.now,
  });
}

describe('FailureCounter', () => {
  it('allows a key until it reaches the failure limit', () => {
    const clock = { now: 0 };
    const counter = counterAt(clock);

    counter.recordFailure('a');
    counter.recordFailure('a');
    expect(counter.msUntilAllowed('a')).toBe(0);

    counter.recordFailure('a');
    expect(counter.msUntilAllowed('a')).toBe(WINDOW_MS);
  });

  it('reports the time left in the window from the first failure', () => {
    const clock = { now: 0 };
    const counter = counterAt(clock);
    counter.recordFailure('a');
    clock.now = 10_000;
    counter.recordFailure('a');
    counter.recordFailure('a');

    expect(counter.msUntilAllowed('a')).toBe(WINDOW_MS - 10_000);
  });

  it('keeps keys apart', () => {
    const counter = counterAt({ now: 0 });
    for (let i = 0; i < 3; i += 1) counter.recordFailure('a');

    expect(counter.msUntilAllowed('b')).toBe(0);
  });

  it('starts a fresh window once the old one has passed', () => {
    const clock = { now: 0 };
    const counter = counterAt(clock);
    for (let i = 0; i < 3; i += 1) counter.recordFailure('a');

    clock.now = WINDOW_MS;
    counter.recordFailure('a');

    expect(counter.msUntilAllowed('a')).toBe(0);
  });

  it('forgets a cleared key', () => {
    const counter = counterAt({ now: 0 });
    for (let i = 0; i < 3; i += 1) counter.recordFailure('a');

    counter.clear('a');

    expect(counter.msUntilAllowed('a')).toBe(0);
    expect(counter.trackedKeys()).toBe(0);
  });

  it('drops expired keys on the first failure after a window', () => {
    const clock = { now: 0 };
    const counter = counterAt(clock);
    counter.recordFailure('a');
    counter.recordFailure('b');

    clock.now = WINDOW_MS;
    counter.recordFailure('c');

    expect(counter.trackedKeys()).toBe(1);
  });
});
