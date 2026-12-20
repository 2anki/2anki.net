import { describe, expect, it } from 'vitest';

import { buildClaudePrompt } from './buildClaudePrompt';
import { BusinessMetricsResponse } from './businessTypes';

const responseWith = (
  weekly: BusinessMetricsResponse['conversions_vs_churn_weekly']
) =>
  ({
    mrr_timeseries: [],
    active_subs_timeseries: [],
    conversions_vs_churn_weekly: weekly,
    failed_payments_weekly: [],
    cancellation_reasons_top: [],
    cancellation_comments_recent: [],
    emoji_feedback_ratings: [],
    emoji_feedback_comments: [],
    signup_countries_90d: [],
  }) as unknown as BusinessMetricsResponse;

describe('buildClaudePrompt — weekly new vs churned', () => {
  it('carries the ended and scheduled counts of each week', () => {
    const prompt = buildClaudePrompt(
      'business',
      responseWith([
        {
          week: '2026-11-30',
          new_paying: 7,
          churned: 4,
          ended: 3,
          scheduled: 6,
        },
      ])
    );

    const block = prompt.slice(prompt.indexOf('New vs churned (12 weeks):'));
    expect(block).toContain('"week": "2026-11-30"');
    expect(block).toContain('"ended": 3');
    expect(block).toContain('"scheduled": 6');
  });

  it('leaves the fields out for a week that does not carry them', () => {
    const prompt = buildClaudePrompt(
      'business',
      responseWith([{ week: '2026-11-30', new_paying: 7, churned: 4 }])
    );

    expect(prompt).toContain('"churned": 4');
    expect(prompt).not.toContain('"ended"');
    expect(prompt).not.toContain('"scheduled"');
  });
});
