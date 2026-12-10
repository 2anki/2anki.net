import { vi } from 'vitest';

import { formatCoverage, measureCoverage, parseDomainCounts } from './coverage';

describe('parseDomainCounts', () => {
  it('reads tab-separated domain and account count lines', () => {
    expect(parseDomainCounts('yopmail.com\t4\nexample.org\t10\n')).toEqual([
      { domain: 'yopmail.com', accounts: 4 },
      { domain: 'example.org', accounts: 10 },
    ]);
  });

  it('skips a header, blank lines and lines without a whole count', () => {
    expect(
      parseDomainCounts('domain\taccounts\n\nexample.org\tmany\nexample.net\t3')
    ).toEqual([{ domain: 'example.net', accounts: 3 }]);
  });
});

describe('measureCoverage', () => {
  it('counts what each signal catches by domain and by account', async () => {
    const lookup = vi.fn(async (domain: string) =>
      domain === 'rotated.example' || domain === 'yopmail.com'
        ? ['mx.yopmail.com']
        : ['mx.ordinary.example']
    );

    const report = await measureCoverage(
      [
        { domain: 'yopmail.com', accounts: 4 },
        { domain: '10minutemail.com', accounts: 2 },
        { domain: 'rotated.example', accounts: 6 },
        { domain: 'school.example', accounts: 88 },
      ],
      lookup
    );

    expect(report).toEqual({
      domains: 4,
      accounts: 100,
      list: { domains: 2, accounts: 6 },
      mailHost: { domains: 2, accounts: 10 },
      mailHostOnly: { domains: 1, accounts: 6 },
      either: { domains: 3, accounts: 12 },
    });
  });

  it('counts a failed lookup as not caught', async () => {
    const lookup = vi.fn(async () => {
      throw new Error('ETIMEOUT');
    });

    const report = await measureCoverage(
      [{ domain: 'slow.example', accounts: 3 }],
      lookup
    );

    expect(report.either).toEqual({ domains: 0, accounts: 0 });
  });
});

describe('formatCoverage', () => {
  it('prints shares only, never a domain', () => {
    const text = formatCoverage({
      domains: 4,
      accounts: 100,
      list: { domains: 2, accounts: 6 },
      mailHost: { domains: 2, accounts: 10 },
      mailHostOnly: { domains: 1, accounts: 6 },
      either: { domains: 3, accounts: 12 },
    });

    expect(text).toContain(
      'either signal: 3 domains (75.0%), 12 accounts (12.0%)'
    );
    expect(text).not.toMatch(/\.example|yopmail/);
  });
});
