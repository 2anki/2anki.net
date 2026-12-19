import knex, { Knex } from 'knex';

import UsersRepository from './UsersRepository';
import { startOfMonthUtc } from '../lib/User/startOfMonthUtc';

async function makeDb(): Promise<Knex> {
  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await db.schema.createTable('users', (t) => {
    t.increments('id');
    t.string('email');
    t.integer('cards_used_this_month').notNullable().defaultTo(0);
    t.boolean('disposable_email').notNullable().defaultTo(false);
    t.timestamp('cards_month_started_at');
  });
  return db;
}

function previousMonthUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
}

async function insertUser(
  db: Knex,
  cardsUsed: number,
  startedAt: Date
): Promise<number> {
  const [id] = await db('users').insert({
    email: 'card-usage@example.com',
    cards_used_this_month: cardsUsed,
    cards_month_started_at: startedAt,
  });
  return id;
}

async function readRow(db: Knex, id: number) {
  return db('users')
    .where({ id })
    .select('cards_used_this_month', 'cards_month_started_at')
    .first();
}

describe('UsersRepository card usage rollover (sqlite integration)', () => {
  let db: Knex;
  let repo: UsersRepository;

  beforeEach(async () => {
    db = await makeDb();
    repo = new UsersRepository(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('getCardUsage returns 0 and persists the reset when the month rolled over', async () => {
    const now = new Date();
    const id = await insertUser(db, 554, previousMonthUtc(now));

    const usage = await repo.getCardUsage(id);

    expect(usage.cards_used).toBe(0);
    const row = await readRow(db, id);
    expect(row.cards_used_this_month).toBe(0);
    expect(new Date(row.cards_month_started_at).toISOString()).toBe(
      startOfMonthUtc(now).toISOString()
    );
  });

  it('getCardUsage leaves a current-month row untouched', async () => {
    const now = new Date();
    const id = await insertUser(db, 42, startOfMonthUtc(now));

    const usage = await repo.getCardUsage(id);

    expect(usage.cards_used).toBe(42);
    const row = await readRow(db, id);
    expect(row.cards_used_this_month).toBe(42);
  });

  it('incrementCardUsage across rollover resets the counter to the increment and moves the month', async () => {
    const now = new Date();
    const id = await insertUser(db, 554, previousMonthUtc(now));

    await repo.incrementCardUsage(id, 30);

    const row = await readRow(db, id);
    expect(row.cards_used_this_month).toBe(30);
    expect(new Date(row.cards_month_started_at).toISOString()).toBe(
      startOfMonthUtc(now).toISOString()
    );
  });

  it('incrementCardUsage within the same month accumulates', async () => {
    const now = new Date();
    const id = await insertUser(db, 40, startOfMonthUtc(now));

    await repo.incrementCardUsage(id, 30);

    const row = await readRow(db, id);
    expect(row.cards_used_this_month).toBe(70);
    expect(new Date(row.cards_month_started_at).toISOString()).toBe(
      startOfMonthUtc(now).toISOString()
    );
  });

  it.each([
    [40, 60, true, 100],
    [41, 60, false, 41],
    [100, 1, false, 100],
  ])(
    'addCardUsageWithinLimit from %i used adding %i fits=%s and leaves %i used',
    async (used, adding, fits, expectedUsed) => {
      const id = await insertUser(db, used, startOfMonthUtc(new Date()));

      const result = await repo.addCardUsageWithinLimit(id, adding, 100);

      expect(result).toBe(fits);
      expect((await readRow(db, id)).cards_used_this_month).toBe(expectedUsed);
    }
  );

  it('addCardUsageWithinLimit resets a previous month in the same statement', async () => {
    const now = new Date();
    const id = await insertUser(db, 100, previousMonthUtc(now));

    const result = await repo.addCardUsageWithinLimit(id, 60, 100);

    expect(result).toBe(true);
    const row = await readRow(db, id);
    expect(row.cards_used_this_month).toBe(60);
    expect(new Date(row.cards_month_started_at).toISOString()).toBe(
      startOfMonthUtc(now).toISOString()
    );
  });

  it('addCardUsageWithinLimit lets a second count in the same month see the first', async () => {
    const id = await insertUser(db, 0, startOfMonthUtc(new Date()));

    const results = await Promise.all([
      repo.addCardUsageWithinLimit(id, 60, 100),
      repo.addCardUsageWithinLimit(id, 60, 100),
    ]);

    expect(results.sort()).toEqual([false, true]);
    expect((await readRow(db, id)).cards_used_this_month).toBe(60);
  });

  it('addCardUsageWithinLimit counts nothing and fits for a deck with no cards', async () => {
    const id = await insertUser(db, 100, startOfMonthUtc(new Date()));

    expect(await repo.addCardUsageWithinLimit(id, 0, 100)).toBe(true);
    expect((await readRow(db, id)).cards_used_this_month).toBe(100);
  });
});

describe('UsersRepository.giveBackCardUsage (sqlite integration)', () => {
  let db: Knex;
  let repo: UsersRepository;

  beforeEach(async () => {
    db = await makeDb();
    repo = new UsersRepository(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('takes the cards off the current month', async () => {
    const id = await insertUser(db, 40, startOfMonthUtc(new Date()));

    await repo.giveBackCardUsage(id, 15);

    expect((await readRow(db, id)).cards_used_this_month).toBe(25);
  });

  it('stops at zero', async () => {
    const id = await insertUser(db, 4, startOfMonthUtc(new Date()));

    await repo.giveBackCardUsage(id, 15);

    expect((await readRow(db, id)).cards_used_this_month).toBe(0);
  });

  it('leaves a previous month alone, since those cards were never in this month', async () => {
    const id = await insertUser(db, 40, previousMonthUtc(new Date()));

    await repo.giveBackCardUsage(id, 15);

    expect((await readRow(db, id)).cards_used_this_month).toBe(40);
  });
});

describe('UsersRepository.incrementCardUsage generated SQL (pg dialect)', () => {
  it('uses bound parameters for the UTC month boundary in a single atomic update', () => {
    const pg = knex({ client: 'pg' });
    const repo = new UsersRepository(pg);

    const sql = (
      repo.incrementCardUsage(7, 30) as unknown as { toString(): string }
    ).toString();

    expect(sql).toMatch(
      /^update "users" set "cards_used_this_month" = CASE WHEN cards_month_started_at < '[^']+' THEN 30 ELSE cards_used_this_month \+ 30 END, "cards_month_started_at" = CASE WHEN cards_month_started_at < '[^']+' THEN '[^']+' ELSE cards_month_started_at END where "id" = 7$/
    );
    expect(sql).not.toMatch(/date_trunc/);
  });

  it('adds cards only while the month total stays within the limit, in one update', () => {
    const pg = knex({ client: 'pg' });
    const repo = new UsersRepository(pg);

    const sql = repo.cardUsageWithinLimitUpdate(7, 30, 100).toString();

    expect(sql).toMatch(
      /^update "users" set "cards_used_this_month" = CASE WHEN cards_month_started_at < '[^']+' THEN 30 ELSE cards_used_this_month \+ 30 END, "cards_month_started_at" = CASE WHEN cards_month_started_at < '[^']+' THEN '[^']+' ELSE cards_month_started_at END where "id" = 7 and \(CASE WHEN cards_month_started_at < '[^']+' THEN 0 ELSE cards_used_this_month END\) \+ 30 <= 100$/
    );
  });
  it('gives cards back in one bounded update for the current month only', () => {
    const pg = knex({ client: 'pg' });
    const repo = new UsersRepository(pg);

    const sql = repo.giveBackCardUsage(7, 30).toString();

    expect(sql).toMatch(
      /^update "users" set "cards_used_this_month" = CASE WHEN cards_used_this_month > 30 THEN cards_used_this_month - 30 ELSE 0 END where "id" = 7 and \("cards_month_started_at" is null or "cards_month_started_at" >= '[^']+'\)$/
    );
  });
});
