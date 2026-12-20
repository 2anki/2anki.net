import { vi } from 'vitest';
import knex from 'knex';

import {
  PerformanceMetricsService,
  buildDurationPercentilesSql,
  buildSlowestJobsSql,
  capSignupCountries,
  SIGNUP_COUNTRIES_PANEL_LIMIT,
} from './PerformanceMetricsService';
import { InMemoryUserVisibleErrorsRepository } from '../../data_layer/UserVisibleErrorsRepository';
import type { IUserVisibleErrorsRepository } from '../../data_layer/UserVisibleErrorsRepository';

describe('PerformanceMetricsService generated SQL', () => {
  const pg = knex({ client: 'pg' });

  afterAll(async () => {
    await pg.destroy();
  });

  const placeholderCount = (sql: string): number =>
    (sql.match(/\?/g) ?? []).length;

  describe('duration percentiles', () => {
    it('times one run, started_at to last edit, dropping untimed and MCP rows', () => {
      const { sql } = pg.raw(buildDurationPercentilesSql(), [1]).toSQL();

      expect(sql).toContain(
        'EXTRACT(EPOCH FROM (last_edited_time - started_at)) * 1000'
      );
      expect(sql).not.toContain('created_at');
      expect(sql).toContain("status = 'done'");
      expect(sql).toContain('started_at IS NOT NULL');
      expect(sql).toContain('last_edited_time IS NOT NULL');
      expect(sql).toContain("type IS DISTINCT FROM 'mcp'");
    });

    it('computes p50, p95, p99 and a total count', () => {
      const { sql } = pg.raw(buildDurationPercentilesSql(), [1]).toSQL();

      expect(sql).toContain('percentile_disc(0.5)');
      expect(sql).toContain('percentile_disc(0.95)');
      expect(sql).toContain('percentile_disc(0.99)');
      expect(sql).toContain('COUNT(*) AS total');
    });

    it('binds exactly the sinceDays window, matching the placeholder count', () => {
      const { sql, bindings } = pg
        .raw(buildDurationPercentilesSql(), [1])
        .toSQL();

      expect(bindings).toEqual([1]);
      expect(placeholderCount(sql)).toBe(bindings.length);
    });
  });

  describe('slowest jobs', () => {
    it('excludes MCP saves and reads last_edited_time as the completion time', () => {
      const { sql } = pg.raw(buildSlowestJobsSql(), [1, 20]).toSQL();

      expect(sql).toContain("type IS DISTINCT FROM 'mcp'");
      expect(sql).toContain('last_edited_time AS completed_at');
      expect(sql).toContain('ORDER BY duration_ms DESC NULLS LAST');
    });

    it('times one run from started_at and drops rows that predate it', () => {
      const { sql } = pg.raw(buildSlowestJobsSql(), [1, 20]).toSQL();

      expect(sql).toContain(
        'EXTRACT(EPOCH FROM (last_edited_time - started_at)) * 1000'
      );
      expect(sql).toContain('started_at IS NOT NULL');
      expect(sql).not.toContain('created_at');
    });

    it('binds the window and the limit, matching the placeholder count', () => {
      const { sql, bindings } = pg.raw(buildSlowestJobsSql(), [1, 20]).toSQL();

      expect(bindings).toEqual([1, 20]);
      expect(placeholderCount(sql)).toBe(bindings.length);
    });
  });
});

function buildMockDb() {
  return {
    raw: vi.fn().mockResolvedValue({
      rows: [{ p50: null, p95: null, p99: null, total: '0' }],
    }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

describe('capSignupCountries', () => {
  const row = (country: string, count: number) => ({ country, count });

  it('caps the list at the panel limit and sums the remainder into others', () => {
    const rows = Array.from({ length: 14 }, (_, i) =>
      row(`C${i.toString().padStart(2, '0')}`, 100 - i)
    );

    const { top, others } = capSignupCountries(rows);

    expect(top).toHaveLength(SIGNUP_COUNTRIES_PANEL_LIMIT);
    expect(top[0]).toEqual(row('C00', 100));
    expect(others).toBe(
      rows
        .slice(SIGNUP_COUNTRIES_PANEL_LIMIT)
        .reduce((sum, r) => sum + r.count, 0)
    );
  });

  it('returns everything with zero others when under the limit', () => {
    const rows = [row('DE', 5), row('US', 3)];

    const { top, others } = capSignupCountries(rows);

    expect(top).toEqual(rows);
    expect(others).toBe(0);
  });
});

describe('PerformanceMetricsService.getUserVisibleErrorCounts', () => {
  it('returns empty array when no repository is provided', async () => {
    const service = new PerformanceMetricsService(buildMockDb());

    const result = await service.getUserVisibleErrorCounts(1);

    expect(result).toEqual([]);
  });

  it('returns counts from the repository', async () => {
    const repo = new InMemoryUserVisibleErrorsRepository();
    await repo.record({
      userId: null,
      surface: 'oauth_google',
      code: 'oauth_cancelled',
    });
    await repo.record({
      userId: null,
      surface: 'oauth_google',
      code: 'oauth_cancelled',
    });
    await repo.record({
      userId: null,
      surface: 'stripe_webhook',
      code: 'stripe_webhook_signature_invalid',
    });

    const service = new PerformanceMetricsService(buildMockDb(), repo);

    const result = await service.getUserVisibleErrorCounts(1);

    expect(result).toEqual([
      { surface: 'oauth_google', code: 'oauth_cancelled', count: 2 },
      {
        surface: 'stripe_webhook',
        code: 'stripe_webhook_signature_invalid',
        count: 1,
      },
    ]);
  });

  it('respects the sinceDays window (24h vs 7d filter)', async () => {
    const repo: IUserVisibleErrorsRepository = {
      record: vi.fn(),
      countBySurfaceAndCode: vi
        .fn()
        .mockResolvedValueOnce([
          { surface: 'oauth_google', code: 'oauth_cancelled', count: 3 },
        ])
        .mockResolvedValueOnce([
          { surface: 'oauth_google', code: 'oauth_cancelled', count: 10 },
          {
            surface: 'stripe_webhook',
            code: 'stripe_webhook_signature_invalid',
            count: 5,
          },
        ]),
    };

    const service = new PerformanceMetricsService(buildMockDb(), repo);

    const result24h = await service.getUserVisibleErrorCounts(1);
    const result7d = await service.getUserVisibleErrorCounts(7);

    expect(repo.countBySurfaceAndCode).toHaveBeenCalledWith(1);
    expect(repo.countBySurfaceAndCode).toHaveBeenCalledWith(7);
    expect(result24h).toHaveLength(1);
    expect(result7d).toHaveLength(2);
  });
});

describe('PerformanceMetricsService — user_visible_errors fields in getMetrics', () => {
  it('calls countBySurfaceAndCode with 1 and 7 for the two windows', async () => {
    const repo: IUserVisibleErrorsRepository = {
      record: vi.fn(),
      countBySurfaceAndCode: vi.fn().mockResolvedValue([]),
    };

    const service = new PerformanceMetricsService(buildMockDb(), repo);

    await service.getUserVisibleErrorCounts(1);
    await service.getUserVisibleErrorCounts(7);

    expect(repo.countBySurfaceAndCode).toHaveBeenCalledWith(1);
    expect(repo.countBySurfaceAndCode).toHaveBeenCalledWith(7);
  });
});
