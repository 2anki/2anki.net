import { vi } from 'vitest';

vi.mock('./eventsSinkInstance', () => ({
  getEventsSink: () => ({ record: vi.fn() }),
  resetEventsSinkForTesting: vi.fn(),
}));

import { track } from './track';

describe('track oversized checkout_completed when only one step drops keys', () => {
  it.each([
    {
      label: 'only utm tags to drop',
      props: { plan: '24h', utm_source: 'google', price_id: 'p'.repeat(1100) },
      expected: 'dropped utm tags',
    },
    {
      label: 'only extra click ids to drop',
      props: {
        plan: '24h',
        gclid: 'g',
        gbraid: 'b',
        wbraid: 'w',
        price_id: 'p'.repeat(1100),
      },
      expected: 'dropped extra click ids',
    },
  ])(
    'warns once for the step that dropped keys ($label)',
    ({ props, expected }) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        track('checkout_completed', { userId: 42, props });
        expect(warn.mock.calls).toEqual([
          [`[events] "checkout_completed" props over 1024 bytes: ${expected}`],
        ]);
        expect(error).toHaveBeenCalledTimes(1);
      } finally {
        warn.mockRestore();
        error.mockRestore();
      }
    }
  );
});
