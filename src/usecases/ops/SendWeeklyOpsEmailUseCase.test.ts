import { vi } from 'vitest';
import type { Knex } from 'knex';

import {
  CLAIM_WEEK_SQL,
  WeeklyOpsEmailRepository,
} from '../../data_layer/WeeklyOpsEmailRepository';
import type { WeeklyOpsFigures } from '../../services/ops/weeklyOpsReport';
import { SendWeeklyOpsEmailUseCase } from './SendWeeklyOpsEmailUseCase';

const MONDAY_SEND = new Date('2026-12-07T06:00:00.000Z');

function stubEventsTable() {
  const claimRows = new Map<number, string>();
  let nextId = 1;
  const trx = {
    raw: async (sql: string, bindings: unknown[]) => {
      if (sql !== CLAIM_WEEK_SQL) {
        return { rows: [] };
      }
      const props = String(bindings[1]);
      if ([...claimRows.values()].includes(props)) {
        return { rows: [] };
      }
      const id = nextId++;
      claimRows.set(id, props);
      return { rows: [{ id }] };
    },
  };
  const database = Object.assign(
    (table: string) => ({
      where: (match: { id: string }) => ({
        del: async () => {
          expect(table).toBe('events');
          return claimRows.delete(Number(match.id)) ? 1 : 0;
        },
      }),
    }),
    {
      transaction: async (work: (t: typeof trx) => Promise<unknown>) =>
        work(trx),
    }
  ) as unknown as Knex;
  return { database, claimRows };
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
  const { database, claimRows } = stubEventsTable();
  const collect = vi.fn(async (weekStart: Date) => figuresFor(weekStart));
  const useCase = new SendWeeklyOpsEmailUseCase({
    claims: new WeeklyOpsEmailRepository(database),
    figures: { collect },
    send,
  });
  return { claimRows, collect, send, useCase };
};

describe('SendWeeklyOpsEmailUseCase', () => {
  it('sends the report for the last complete week from Monday 06:00 UTC', async () => {
    const { useCase, send, collect } = setup();

    const outcome = await useCase.execute(MONDAY_SEND);

    expect(outcome).toEqual({
      status: 'sent',
      week: '2026-11-30',
      rule: 'source_unavailable',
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

  it('keeps the claim when the provider call fails, so a send that may have gone out is never repeated', async () => {
    const send = vi
      .fn<(subject: string, body: string) => Promise<void>>()
      .mockRejectedValueOnce(
        Object.assign(new Error('socket hang up after 202'), {
          code: 'ETIMEDOUT',
        })
      )
      .mockResolvedValue(undefined);
    const { useCase, claimRows } = setup(send);

    const failed = await useCase.execute(MONDAY_SEND);
    const nextTick = await useCase.execute(
      new Date('2026-12-07T07:00:00.000Z')
    );

    expect(failed).toEqual({
      status: 'send_failed',
      week: '2026-11-30',
      error: 'Error ETIMEDOUT',
    });
    expect(nextTick).toEqual({ status: 'already_sent', week: '2026-11-30' });
    expect(claimRows.size).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('gives the claim back when the figures fail before any send, so the next tick retries', async () => {
    const { useCase, collect, send, claimRows } = setup();
    collect.mockRejectedValueOnce(new Error('pool exhausted'));

    await expect(useCase.execute(MONDAY_SEND)).rejects.toThrow(
      'pool exhausted'
    );
    expect(claimRows.size).toBe(0);
    expect(send).not.toHaveBeenCalled();

    const retry = await useCase.execute(new Date('2026-12-07T07:00:00.000Z'));
    expect(retry).toMatchObject({ status: 'sent', week: '2026-11-30' });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
