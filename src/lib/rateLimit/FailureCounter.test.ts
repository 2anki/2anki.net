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

  it('takes back one failure from a key', () => {
    const counter = counterAt({ now: 0 });
    for (let i = 0; i < 3; i += 1) counter.recordFailure('a');

    counter.forgiveOne('a');

    expect(counter.msUntilAllowed('a')).toBe(0);
    counter.recordFailure('a');
    expect(counter.msUntilAllowed('a')).toBe(WINDOW_MS);
  });

  it('stops tracking a key once its last failure is taken back', () => {
    const counter = counterAt({ now: 0 });
    counter.recordFailure('a');

    counter.forgiveOne('a');
    counter.forgiveOne('a');

    expect(counter.trackedKeys()).toBe(0);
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

  describe('with a ceiling on tracked keys', () => {
    function cappedCounter() {
      return new FailureCounter({
        windowMs: WINDOW_MS,
        maxFailures: 3,
        maxKeys: 2,
        now: () => 0,
      });
    }

    it('stays at the ceiling and keeps counting the newest key', () => {
      const counter = cappedCounter();
      counter.recordFailure('a');
      counter.recordFailure('b');
      for (let i = 0; i < 3; i += 1) counter.recordFailure('c');

      expect(counter.trackedKeys()).toBe(2);
      expect(counter.msUntilAllowed('c')).toBe(WINDOW_MS);
    });

    it('evicts the oldest key to make room', () => {
      const counter = cappedCounter();
      for (let i = 0; i < 3; i += 1) counter.recordFailure('a');
      for (let i = 0; i < 3; i += 1) counter.recordFailure('b');
      counter.recordFailure('c');

      expect(counter.msUntilAllowed('a')).toBe(0);
      expect(counter.msUntilAllowed('b')).toBe(WINDOW_MS);
    });
  });
});
