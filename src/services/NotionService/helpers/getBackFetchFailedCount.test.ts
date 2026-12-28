import { getBackFetchFailedCount } from './getBackFetchFailedCount';

const report = (entries: Array<{ reason_code: string; count: number }>) => ({
  summary: { blocks_seen: 12, cards_created: 9, blocks_skipped: 3 },
  entries: entries.map((entry) => ({
    stage: 'card',
    human_reason: 'reason',
    ...entry,
  })),
});

describe('getBackFetchFailedCount', () => {
  it('reads the back_fetch_failed entry of a stored report', () => {
    expect(
      getBackFetchFailedCount(
        report([
          { reason_code: 'empty_back', count: 2 },
          { reason_code: 'back_fetch_failed', count: 3 },
        ])
      )
    ).toBe(3);
  });

  it('reads a report stored as JSON text', () => {
    expect(
      getBackFetchFailedCount(
        JSON.stringify(report([{ reason_code: 'back_fetch_failed', count: 1 }]))
      )
    ).toBe(1);
  });

  it('is 0 without the entry or without a report', () => {
    expect(
      getBackFetchFailedCount(report([{ reason_code: 'empty_back', count: 4 }]))
    ).toBe(0);
    expect(getBackFetchFailedCount(null)).toBe(0);
  });
});
