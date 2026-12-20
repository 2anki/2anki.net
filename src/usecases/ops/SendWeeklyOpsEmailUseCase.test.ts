import { vi } from 'vitest';

import type { IWeeklyOpsEmailClaims } from '../../data_layer/WeeklyOpsEmailRepository';
import type { WeeklyOpsFigures } from '../../services/ops/weeklyOpsReport';
import { SendWeeklyOpsEmailUseCase } from './SendWeeklyOpsEmailUseCase';

const MONDAY_SEND = new Date('2026-12-07T06:00:00.000Z');

class InMemoryClaims implements IWeeklyOpsEmailClaims {
  readonly rows = new Map<string, string>();

  private nextId = 1;

  async claim(week: string): Promise<string | null> {
    if ([...this.rows.values()].includes(week)) {
      return null;
    }
    const id = String(this.nextId++);
    this.rows.set(id, week);
    return id;
  }

  async release(claimId: string): Promise<void> {
    this.rows.delete(claimId);
  }
}

const figuresFor = (weekStart: Date): WeeklyOpsFigures => ({
  week: weekStart.toISOString().slice(0, 10),
  subscriptions: {
    available: true,
    value: {
      newPaying: { lastWeek: 8, average: 8 },
      ended: { lastWeek: 3, average: 3 },
      stillRunningCancels: 2,
    },
  },
  sales: {
    available: false,
    source: 'Stripe sales',
    reason: 'rate limited',
  },
  passSales: { available: true, value: { lastWeek: 5, average: 5 } },
  paidNoDeck: {
    available: true,
    value: {
      triedAndFailed: { lastWeek: 1, average: 1 },
      neverTried: { lastWeek: 2, average: 2 },
    },
  },
});

const setup = (
  send = vi.fn<(subject: string, body: string) => Promise<void>>(
    async () => undefined
  )
) => {
  const claims = new InMemoryClaims();
  const collect = vi.fn(async (weekStart: Date) => figuresFor(weekStart));
  const useCase = new SendWeeklyOpsEmailUseCase({
    claims,
    figures: { collect },
    send,
  });
  return { claims, collect, send, useCase };
};

describe('SendWeeklyOpsEmailUseCase', () => {
  it('sends the report for the last complete week from Monday 06:00 UTC', async () => {
    const { useCase, send, collect } = setup();

    const outcome = await useCase.execute(MONDAY_SEND);

    expect(outcome).toEqual({
      status: 'sent',
      week: '2026-11-30',
      nextStep:
        'Find out why Stripe sales was unavailable (rate limited). The numbers below are incomplete until it is back.',
    });
    expect(collect).toHaveBeenCalledWith(new Date('2026-11-30T00:00:00.000Z'));
    expect(send).toHaveBeenCalledWith(
      '2anki week of 2026-11-30',
      expect.stringContaining(
        'This month so far: unavailable (Stripe sales: rate limited)'
      )
    );
  });

  it('waits until 06:00 UTC on Monday', async () => {
    const { useCase, send } = setup();

    const outcome = await useCase.execute(new Date('2026-12-07T05:59:59.000Z'));

    expect(outcome).toEqual({ status: 'too_early', week: '2026-11-30' });
    expect(send).not.toHaveBeenCalled();
  });

  it('sends once a week, however many ticks and restarts follow', async () => {
    const { useCase, send } = setup();

    const outcomes = [];
    for (const at of [
      MONDAY_SEND,
      new Date('2026-12-07T07:00:00.000Z'),
      new Date('2026-12-09T13:00:00.000Z'),
      new Date('2026-12-13T23:59:00.000Z'),
    ]) {
      outcomes.push((await useCase.execute(at)).status);
    }

    expect(outcomes).toEqual([
      'sent',
      'already_sent',
      'already_sent',
      'already_sent',
    ]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('sends again for the next week', async () => {
    const { useCase, send } = setup();

    await useCase.execute(MONDAY_SEND);
    const next = await useCase.execute(new Date('2026-12-14T06:00:00.000Z'));

    expect(next).toMatchObject({ status: 'sent', week: '2026-12-07' });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('lets a parallel tick from the other deploy colour skip while one claim holds', async () => {
    const { useCase, send } = setup();

    const outcomes = await Promise.all([
      useCase.execute(MONDAY_SEND),
      useCase.execute(MONDAY_SEND),
    ]);

    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual([
      'already_sent',
      'sent',
    ]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('gives the claim back when the send fails, so the next tick retries', async () => {
    const send = vi
      .fn<(subject: string, body: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('sendgrid down'))
      .mockResolvedValue(undefined);
    const { useCase, claims } = setup(send);

    await expect(useCase.execute(MONDAY_SEND)).rejects.toThrow('sendgrid down');
    expect(claims.rows.size).toBe(0);

    const retry = await useCase.execute(new Date('2026-12-07T07:00:00.000Z'));
    expect(retry).toMatchObject({ status: 'sent', week: '2026-11-30' });
    expect(send).toHaveBeenCalledTimes(2);
  });
});
