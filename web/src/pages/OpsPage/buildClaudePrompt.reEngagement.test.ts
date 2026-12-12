import { describe, expect, it } from 'vitest';

import { buildClaudePrompt } from './buildClaudePrompt';
import { BusinessMetricsResponse } from './businessTypes';

describe('buildClaudePrompt — removed survey metrics', () => {
  it('has no re-engagement block, even for a response that still carries the fields', () => {
    const responseFromAnOlderServer = {
      mrr_timeseries: [],
      active_subs_timeseries: [],
      conversions_vs_churn_weekly: [],
      failed_payments_weekly: [],
      cancellation_reasons_top: [],
      cancellation_comments_recent: [],
      emoji_feedback_ratings: [],
      emoji_feedback_comments: [],
      signup_countries_90d: [],
      reengagement_reasons_top: [{ reason: 'stale reason', count: 1 }],
      reengagement_comments_recent: [{ comment: 'stale comment' }],
    } as unknown as BusinessMetricsResponse;

    const prompt = buildClaudePrompt('business', responseFromAnOlderServer);

    expect(prompt).toContain('Cancellation comments (recent)');
    expect(prompt).not.toContain('Re-engagement');
    expect(prompt).not.toContain('stale');
  });
});
