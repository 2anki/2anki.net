import { afterEach, describe, expect, it, vi } from 'vitest';
import { rescueStatusFromResponse } from './rescueStatus';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('rescueStatusFromResponse', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('says nothing once the re-run has started', async () => {
    expect(
      await rescueStatusFromResponse(json(202, { jobId: 1, restarted: true }))
    ).toBeNull();
  });

  it('reads a free user over the monthly limit as the limit line', async () => {
    expect(
      await rescueStatusFromResponse(
        json(402, { reason: 'monthly_limit', cards_used: 100, limit: 100 })
      )
    ).toEqual({ kind: 'limit', limit: 100 });
  });

  it('keeps the usage and reset date the limit refusal carries', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T09:00:00.000Z'));
    expect(
      await rescueStatusFromResponse(
        json(402, {
          reason: 'monthly_limit',
          code: 'monthly_limit',
          cards_used: 100,
          limit: 100,
          reset_on: '2026-12-01T00:00:00.000Z',
        })
      )
    ).toEqual({
      kind: 'limit',
      limit: 100,
      monthlyLimit: {
        cardsUsed: 100,
        limit: 100,
        resetOn: '2026-12-01T00:00:00.000Z',
      },
    });
  });

  it('reads the free one-at-a-time limit as its own line', async () => {
    expect(
      await rescueStatusFromResponse(
        json(402, { reason: 'free_plan_one_at_a_time' })
      )
    ).toEqual({ kind: 'oneAtATime' });
  });

  it('maps the one-at-a-time 402 to oneAtATime', async () => {
    expect(
      await rescueStatusFromResponse(
        json(402, {
          reason: 'free_plan_one_at_a_time',
          code: 'free_plan_one_at_a_time',
        })
      )
    ).toEqual({ kind: 'oneAtATime' });
  });

  it('reads a conversion already in flight as already running', async () => {
    expect(
      await rescueStatusFromResponse(
        json(409, { reason: 'already_in_progress' })
      )
    ).toEqual({ kind: 'alreadyRunning' });
  });

  it.each([500, 401, 400])(
    'reads any other status (%s) as a retry line',
    async (status) => {
      expect(
        await rescueStatusFromResponse(new Response('oops', { status }))
      ).toEqual({ kind: 'failed' });
    }
  );
});
